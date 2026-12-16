import copy
import uuid
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

from django.conf import settings
from django.core.cache import cache
from django.test import SimpleTestCase
from django.urls import reverse
from rest_framework.test import APIClient

from apps.api.system_settings import DEFAULT_SYSTEM_SETTINGS, SystemSettingsView
from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    PUBLIC_SYSTEM_SETTINGS_CACHE_KEY,
    PublicCacheRefreshInProgress,
    PublicCacheUnavailable,
    get_or_build_public_payload,
    invalidate_public_cache,
    invalidate_public_cache_on_commit,
)


class PublicMpaResponseCacheTests(SimpleTestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    @patch("apps.api.public_mpa_views.get_public_system_settings")
    @patch("apps.api.public_mpa_views.list_public_mpa_projections")
    def test_cold_then_warm_requests_serialize_once_and_return_identical_payload(
        self,
        projections,
        public_settings,
    ):
        public_settings.return_value = {"publicMap": {"showMpaInformation": True}}
        projections.return_value = [
            {
                "id": str(uuid.uuid4()),
                "name": "Public MPA",
                "mpa_type": "marine sanctuary",
                "barangay": "Poblacion",
                "status": "active",
                "date_established": "2020-01-01",
                "public_description": "Public description",
                "public_history": None,
                "area_ha": 12.5,
                "geometry": {"type": "MultiPolygon", "coordinates": []},
                "spatial_components": [
                    {
                        "id": str(uuid.uuid4()),
                        "name": "Public reserve",
                        "component_type": "reserve",
                        "parent_component_id": None,
                        "display_order": 0,
                        "geometry": {
                            "type": "MultiPolygon",
                            "coordinates": [],
                        },
                    }
                ],
                "internal_notes": "must not be cached",
                "audit_metadata": {"actor": "private-user-id"},
            }
        ]

        cold = self.client.get(reverse("public-mpa-list"))
        warm = self.client.get(
            reverse("public-mpa-list"),
            {"ignored": "attacker-controlled-query"},
        )

        self.assertEqual(cold.status_code, 200)
        self.assertEqual(warm.status_code, 200)
        self.assertEqual(cold.json(), warm.json())
        projections.assert_called_once()
        public_settings.assert_called_once()

        revision = cache.get(f"{PUBLIC_MPA_CACHE_KEY}:revision")
        cached_payload = cache.get(f"{PUBLIC_MPA_CACHE_KEY}:r{revision}")
        self.assertEqual(cached_payload, cold.json())
        self.assertEqual(
            set(cached_payload[0]),
            {
                "id",
                "name",
                "mpa_type",
                "barangay",
                "status",
                "date_established",
                "public_description",
                "public_history",
                "area_ha",
                "declared_area_ha",
                "geometry",
                "spatial_components",
            },
        )
        self.assertNotIn("internal_notes", repr(cached_payload))
        self.assertNotIn("audit_metadata", repr(cached_payload))
        self.assertNotIn("private-user-id", repr(cached_payload))

    @patch("apps.api.public_mpa_views.get_public_system_settings")
    @patch("apps.api.public_mpa_views.list_public_mpa_projections")
    def test_empty_projection_is_cached_and_setting_can_hide_mpas(
        self,
        projections,
        public_settings,
    ):
        public_settings.return_value = {"publicMap": {"showMpaInformation": True}}
        projections.return_value = []

        first = self.client.get(reverse("public-mpa-list"))
        second = self.client.get(reverse("public-mpa-list"))
        self.assertEqual(first.json(), [])
        self.assertEqual(second.json(), [])
        projections.assert_called_once()

        cache.clear()
        public_settings.return_value = {"publicMap": {"showMpaInformation": False}}
        hidden = self.client.get(reverse("public-mpa-list"))
        self.assertEqual(hidden.status_code, 200)
        self.assertEqual(hidden.json(), [])
        projections.assert_called_once()

    def test_public_mpa_cache_uses_configured_bounded_ttl(self):
        self.assertGreater(settings.PUBLIC_MPA_CACHE_SECONDS, 0)
        self.assertLessEqual(settings.PUBLIC_MPA_CACHE_SECONDS, 3600)
        self.assertGreater(settings.PUBLIC_SYSTEM_SETTINGS_CACHE_SECONDS, 0)
        self.assertLessEqual(settings.PUBLIC_SYSTEM_SETTINGS_CACHE_SECONDS, 3600)

    def test_public_mpa_cache_entry_uses_its_configured_ttl(self):
        with patch(
            "apps.core.public_cache.cache.set",
            wraps=cache.set,
        ) as cache_set:
            get_or_build_public_payload(
                PUBLIC_MPA_CACHE_KEY,
                lambda: [],
                timeout=37,
            )

        self.assertEqual(cache_set.call_args.kwargs["timeout"], 37)

    def test_concurrent_cold_request_fails_safely_after_bounded_wait(self):
        from apps.core import public_cache

        with (
            patch.object(public_cache, "_CACHE_WAIT_SECONDS", 0),
            patch.object(cache, "add", side_effect=[True, False]),
            patch.object(cache, "get", side_effect=lambda _key, default=None: default),
        ):
            with self.assertRaises(PublicCacheRefreshInProgress):
                get_or_build_public_payload(
                    PUBLIC_MPA_CACHE_KEY,
                    lambda: self.fail("A waiting request must not duplicate projection work."),
                    timeout=600,
                )

    @patch(
        "apps.api.public_mpa_views.get_or_build_public_payload",
        side_effect=PublicCacheUnavailable,
    )
    def test_public_mpa_cache_failure_is_a_controlled_503(self, _cache_payload):
        response = self.client.get(reverse("public-mpa-list"))

        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            response.json()["detail"],
            "Public data is temporarily unavailable.",
        )

    def test_public_mpa_invalidation_is_deferred_until_commit(self):
        namespace = PUBLIC_MPA_CACHE_KEY
        self.assertEqual(
            get_or_build_public_payload(namespace, lambda: [], timeout=600),
            [],
        )

        callbacks = []
        with patch(
            "apps.core.public_cache.transaction.on_commit",
            side_effect=lambda callback: callbacks.append(callback),
        ):
            invalidate_public_cache_on_commit(namespace)

        self.assertEqual(len(callbacks), 1)
        builder = patch("apps.api.public_mpa_views.list_public_mpa_projections")
        with builder as projections, patch(
            "apps.api.public_mpa_views.get_public_system_settings",
            return_value={"publicMap": {"showMpaInformation": True}},
        ):
            projections.return_value = []
            still_cached = self.client.get(reverse("public-mpa-list"))
            self.assertEqual(still_cached.json(), [])
            projections.assert_not_called()

        callbacks[0]()
        with patch(
            "apps.api.public_mpa_views.get_public_system_settings",
            return_value={"publicMap": {"showMpaInformation": True}},
        ), patch(
            "apps.api.public_mpa_views.list_public_mpa_projections",
            return_value=[],
        ) as projections:
            refreshed = self.client.get(reverse("public-mpa-list"))

        self.assertEqual(refreshed.json(), [])
        projections.assert_called_once()

    def test_invalidation_advances_revision_and_rebuilds_entry(self):
        calls = []

        def build():
            calls.append(None)
            return ["public"]

        first = get_or_build_public_payload(
            PUBLIC_MPA_CACHE_KEY,
            build,
            timeout=600,
        )
        invalidate_public_cache(PUBLIC_MPA_CACHE_KEY)
        second = get_or_build_public_payload(
            PUBLIC_MPA_CACHE_KEY,
            build,
            timeout=600,
        )

        self.assertEqual(first, ["public"])
        self.assertEqual(second, ["public"])
        self.assertEqual(len(calls), 2)


class PublicSystemSettingsCacheTests(SimpleTestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    @patch("apps.api.system_settings._ensure_default_settings")
    def test_public_settings_cold_and_warm_requests_use_allowlisted_payload(
        self,
        ensure_settings,
    ):
        settings_payload = copy.deepcopy(DEFAULT_SYSTEM_SETTINGS)
        settings_payload["notifications"]["internal_option"] = "private"
        ensure_settings.return_value = settings_payload

        first = self.client.get(reverse("public-system-settings"))
        second = self.client.get(reverse("public-system-settings"))

        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json(), second.json())
        ensure_settings.assert_called_once()
        self.assertNotIn("effectiveness", first.json())
        self.assertNotIn("notifications", first.json())
        revision = cache.get(f"{PUBLIC_SYSTEM_SETTINGS_CACHE_KEY}:revision")
        self.assertEqual(
            cache.get(f"{PUBLIC_SYSTEM_SETTINGS_CACHE_KEY}:r{revision}"),
            first.json(),
        )

    def test_public_cache_backend_error_is_controlled(self):
        from redis.exceptions import ConnectionError

        with patch(
            "apps.core.public_cache.cache.get",
            side_effect=ConnectionError("private-cache-credentials"),
        ):
            with self.assertRaises(PublicCacheUnavailable) as raised:
                get_or_build_public_payload(
                    PUBLIC_SYSTEM_SETTINGS_CACHE_KEY,
                    lambda: {"public": True},
                    timeout=60,
                )

        self.assertEqual(
            str(raised.exception.detail),
            "Public data is temporarily unavailable.",
        )
        self.assertNotIn("private-cache-credentials", str(raised.exception))

    @patch("apps.api.public_mpa_views.list_public_mpa_projections")
    @patch("apps.api.system_settings.AuditLog.objects.create")
    @patch("apps.api.system_settings.SystemSetting.objects.get_or_create")
    @patch("apps.api.system_settings.SystemSetting.objects.filter")
    @patch("apps.api.system_settings._ensure_default_settings")
    def test_admin_settings_update_invalidates_public_settings_and_mpa_entries(
        self,
        ensure_settings,
        filter_settings,
        get_or_create,
        create_audit,
        projections,
    ):
        original = copy.deepcopy(DEFAULT_SYSTEM_SETTINGS)
        updated = copy.deepcopy(DEFAULT_SYSTEM_SETTINGS)
        updated["publicMap"]["showMpaInformation"] = False
        ensure_settings.side_effect = [original, updated]
        filter_settings.return_value.first.return_value = SimpleNamespace(
            setting_value=copy.deepcopy(original),
            save=Mock(),
        )
        setting_record = filter_settings.return_value.first.return_value
        get_or_create.return_value = (setting_record, False)
        projections.return_value = [
            {
                "id": str(uuid.uuid4()),
                "name": "Public MPA",
                "mpa_type": "marine sanctuary",
                "barangay": None,
                "status": "active",
                "date_established": None,
                "public_description": None,
                "public_history": None,
                "area_ha": 1.0,
                "geometry": {"type": "MultiPolygon", "coordinates": []},
                "spatial_components": [],
            }
        ]
        admin = SimpleNamespace(
            pk=uuid.uuid4(),
            user_id=uuid.uuid4(),
            is_authenticated=True,
            status="active",
            must_change_password=False,
            role_code="admin",
        )
        callbacks = []

        with (
            patch(
                "apps.core.public_cache.transaction.on_commit",
                side_effect=lambda callback: callbacks.append(callback),
            ),
        ):
            settings_before = self.client.get(reverse("public-system-settings"))
            mpas_before = self.client.get(reverse("public-mpa-list"))
            self.assertEqual(settings_before.json()["publicMap"]["showMpaInformation"], True)
            self.assertEqual(len(mpas_before.json()), 1)

            updated_response = SystemSettingsView.patch.__wrapped__(
                SystemSettingsView(),
                SimpleNamespace(
                    data={"publicMap": {"showMpaInformation": False}},
                    user=admin,
                ),
            )
            self.assertEqual(updated_response.data["publicMap"]["showMpaInformation"], False)

        self.assertEqual(len(callbacks), 2)
        for callback in callbacks:
            callback()

        settings_after = self.client.get(reverse("public-system-settings"))
        mpas_after = self.client.get(reverse("public-mpa-list"))

        self.assertEqual(settings_after.json()["publicMap"]["showMpaInformation"], False)
        self.assertEqual(mpas_after.json(), [])
        ensure_settings.assert_has_calls([call(), call()])
        projections.assert_called_once()
        create_audit.assert_called_once()
