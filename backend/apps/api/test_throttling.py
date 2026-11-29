import os
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import patch

from django.conf import settings
from django.core.cache import cache
from django.db import connection
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from redis.exceptions import RedisError
from django.urls import reverse
from rest_framework.test import APIClient
from rest_framework.settings import api_settings
from rest_framework.throttling import AnonRateThrottle, ScopedRateThrottle

from apps.domain.models import Role, User
from apps.identity.models import RefreshTokenSession
from apps.identity.services import issue_login_tokens
from apps.api.public_mpa_views import PublicMpaListView
from apps.core.views import health
from apps.core.throttles import (
    AuthenticatedUserRateThrottle,
    CacheFailureSafeAnonRateThrottle,
    CacheFailureSafeScopedRateThrottle,
)
from apps.identity.account_views import (
    AdminTargetPasswordResetThrottle,
    ManagedUserEmergencyRecoveryView,
    ManagedUserPasswordResetView,
)
from apps.identity.services import InvalidCredentials, InvalidRefreshToken
from apps.api.throttles import PublicGisRateThrottle
from apps.identity.views import LoginView, RefreshView


class ApplicationThrottleTests(SimpleTestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    @staticmethod
    def _rates(**overrides):
        """Throttle rates are read from settings.REST_FRAMEWORK first (core/throttles.py), so tests set them there."""
        configured = settings.REST_FRAMEWORK
        return override_settings(
            REST_FRAMEWORK={
                **configured,
                "DEFAULT_THROTTLE_RATES": {**configured["DEFAULT_THROTTLE_RATES"], **overrides},
            }
        )

    def test_normal_anonymous_request_succeeds_and_limit_returns_retry_after(self):
        with (
            self._rates(**{"anon": "2/min"}),
            patch(
                "apps.api.system_settings._ensure_default_settings",
                return_value={"publicMap": {}},
            ),
        ):
            first = self.client.get(reverse("public-system-settings"))
            second = self.client.get(reverse("public-system-settings"))
            limited = self.client.get(reverse("public-system-settings"))

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(limited.status_code, 429)
        self.assertIn("Retry-After", limited)
        self.assertNotIn("cache", limited.content.decode().lower())

    def test_public_mpa_has_anonymous_and_stricter_gis_limits(self):
        with (
            self._rates(anon="10/min", public_gis="2/min"),
            patch(
                "apps.api.public_mpa_views.get_public_system_settings",
                return_value={"publicMap": {"showMpaInformation": True}},
            ),
            patch(
                "apps.api.public_mpa_views.list_public_mpa_projections",
                return_value=[],
            ),
        ):
            first = self.client.get(reverse("public-mpa-list"))
            second = self.client.get(reverse("public-mpa-list"))
            limited = self.client.get(reverse("public-mpa-list"))
            cache.clear()
            recovered = self.client.get(reverse("public-mpa-list"))

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(limited.status_code, 429)
        self.assertIn(
            CacheFailureSafeAnonRateThrottle,
            PublicMpaListView.throttle_classes,
        )
        self.assertIn(PublicGisRateThrottle, PublicMpaListView.throttle_classes)
        self.assertEqual(PublicMpaListView.throttle_scope, "public_gis")

        self.assertEqual(recovered.status_code, 200)

    def test_anonymous_limit_uses_remote_addr_and_ignores_untrusted_forwarded_header(self):
        self.assertEqual(
            api_settings.NUM_PROXIES,
            0,
        )
        with (
            self._rates(**{"anon": "1/min"}),
            patch(
                "apps.api.system_settings._ensure_default_settings",
                return_value={"publicMap": {}},
            ),
        ):
            first = self.client.get(
                reverse("public-system-settings"),
                REMOTE_ADDR="192.0.2.10",
                HTTP_X_FORWARDED_FOR="198.51.100.10",
            )
            spoofed = self.client.get(
                reverse("public-system-settings"),
                REMOTE_ADDR="192.0.2.10",
                HTTP_X_FORWARDED_FOR="198.51.100.11",
            )
            separate_ip = self.client.get(
                reverse("public-system-settings"),
                REMOTE_ADDR="192.0.2.11",
            )

        self.assertEqual(first.status_code, 200)
        self.assertEqual(spoofed.status_code, 429)
        self.assertEqual(separate_ip.status_code, 200)

    def test_health_endpoint_is_unthrottled_for_platform_checks(self):
        with self._rates(**{"anon": "1/min"}):
            responses = [self.client.get(reverse("health")) for _ in range(3)]

        self.assertEqual(
            [response.status_code for response in responses],
            [200, 200, 200],
        )
        self.assertEqual(health.cls.throttle_classes, [])

    def test_existing_login_and_refresh_scopes_still_throttle(self):
        self.assertEqual(LoginView.throttle_scope, "auth_login")
        self.assertEqual(RefreshView.throttle_scope, "auth_refresh")
        self.assertEqual(
            LoginView.throttle_classes,
            [CacheFailureSafeScopedRateThrottle],
        )
        self.assertEqual(
            RefreshView.throttle_classes,
            [CacheFailureSafeScopedRateThrottle],
        )

        rates = {"auth_login": "2/min", "auth_refresh": "2/min"}
        with (
            self._rates(**rates),
            patch(
                "apps.identity.views.create_login_mfa_challenge",
                side_effect=InvalidCredentials,
            ) as authenticate,
        ):
            login_responses = [
                self.client.post(
                    reverse("auth-login"),
                    {"email": "nobody@example.invalid", "password": "not-a-secret"},
                    format="json",
                )
                for _ in range(3)
            ]

        self.assertEqual(
            [response.status_code for response in login_responses],
            [401, 401, 429],
        )
        self.assertEqual(authenticate.call_count, 2)

        cache.clear()
        with (
            self._rates(**rates),
            patch(
                "apps.identity.views.rotate_refresh_token",
                side_effect=InvalidRefreshToken,
            ) as rotate,
        ):
            refresh_responses = [
                self.client.post(
                    reverse("auth-refresh"),
                    {"refresh": "test-refresh-token"},
                    format="json",
                )
                for _ in range(3)
            ]

        self.assertEqual(
            [response.status_code for response in refresh_responses],
            [401, 401, 429],
        )
        self.assertEqual(rotate.call_count, 2)

    def test_admin_reset_and_emergency_recovery_keep_specialized_scopes(self):
        self.assertEqual(
            ManagedUserPasswordResetView.throttle_classes,
            [AdminTargetPasswordResetThrottle],
        )
        self.assertEqual(
            ManagedUserPasswordResetView.throttle_scope,
            "admin_password_reset",
        )
        self.assertEqual(
            ManagedUserEmergencyRecoveryView.throttle_classes,
            [CacheFailureSafeScopedRateThrottle],
        )
        self.assertEqual(
            ManagedUserEmergencyRecoveryView.throttle_scope,
            "admin_emergency_recovery",
        )

    @staticmethod
    def _user():
        return SimpleNamespace(
            pk=uuid.uuid4(),
            user_id=uuid.uuid4(),
            email="staff@example.invalid",
            display_name="Test Staff",
            role_label="Staff",
            role_code="staff",
            status="active",
            must_change_password=False,
            is_authenticated=True,
        )


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class AuthenticatedUserThrottleTests(TestCase):
    """Per-user limits through real tokens and real session validation. `auth-me` reads the database (Protected Authority state)."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user, self.other_user = self._user(), self._user()

    @staticmethod
    def _user():
        user_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, 'Throttle test', 'active')",
                [user_id, Role.objects.get(role_code="staff").role_id, f"{user_id}@example.invalid"],
            )
        return User.objects.get(pk=user_id)

    @staticmethod
    def _client(user):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")
        return client

    def test_authenticated_requests_are_limited_per_user_not_shared(self):
        first_login, second_login = self._client(self.user), self._client(self.user)
        other = self._client(self.other_user)
        path = reverse("auth-me")
        with ApplicationThrottleTests._rates(user="2/min"):
            self.assertEqual([first_login.get(path).status_code for _ in range(2)], [200, 200])
            limited = first_login.get(path)
            self.assertEqual(limited.status_code, 429)
            self.assertIn("Retry-After", limited)
            # The limit belongs to the user: another login of the same user is limited, another user is not.
            self.assertEqual(second_login.get(path).status_code, 429)
            self.assertEqual([other.get(path).status_code for _ in range(3)], [200, 200, 429])

        self.user.refresh_from_db()
        self.assertEqual(self.user.status, "active")
        cache.clear()
        self.assertEqual(first_login.get(path).status_code, 200)

    def test_session_validation_is_unaffected_by_throttling(self):
        path = reverse("auth-me")
        client = self._client(self.user)
        self.assertEqual(client.get(path).status_code, 200)
        self.assertEqual(APIClient().get(path).status_code, 401)
        RefreshTokenSession.objects.filter(user_id=self.user.pk).update(revoked_at=timezone.now())
        self.assertEqual(client.get(path).status_code, 401)
        other = self._client(self.other_user)
        self.assertEqual(other.get(path).status_code, 200)
        User.objects.filter(pk=self.other_user.pk).update(status="suspended")
        self.assertEqual(other.get(path).status_code, 401)

    def test_unavailable_cache_fails_closed_for_authenticated_requests(self):
        client = self._client(self.user)
        with patch.object(AuthenticatedUserRateThrottle, "cache") as broken:
            broken.get.side_effect = RedisError("INTERNAL_ONLY_MARKER")
            response = client.get(reverse("auth-me"))
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("INTERNAL_ONLY_MARKER", response.content.decode())
