import os
import unittest
import uuid
from datetime import date
from types import SimpleNamespace
from unittest.mock import patch

from django.core.cache import cache
from django.db import connection, transaction
from django.test import SimpleTestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import User
from apps.identity.services import issue_login_tokens
from apps.domain.selectors.legal import resolve_legal_state
from apps.domain.services.publication import project_public_mpa
from apps.api.approval_serializers import ApprovalRequestSerializer
from apps.api.incident_serializers import IncidentCreateSerializer, IncidentUpdateSerializer
from apps.api.meat_serializers import (
    MeatAssessmentCreateSerializer,
    MeatAssessmentUpdateSerializer,
    MeatResponsesWriteSerializer,
)
from apps.api.system_settings import _changed_setting_paths
from apps.api.serializers import (
    EcosystemRecordCreateSerializer,
    EcosystemRecordUpdateSerializer,
)


def _ordinance(ordinance_id, legal_status="active", **extra):
    return {
        "ordinance_id": ordinance_id,
        "legal_status": legal_status,
        "lifecycle_status": "active",
        **extra,
    }


def _relationship(source_id, target_id, relationship_type, **extra):
    return {
        "relationship_id": uuid.uuid4(),
        "source_ordinance_id": source_id,
        "target_ordinance_id": target_id,
        "relationship_type": relationship_type,
        **extra,
    }


def _session_access_token(user_or_id):
    user_id = getattr(user_or_id, "pk", user_or_id)
    user = User.objects.get(pk=user_id)
    return issue_login_tokens(user)["access"]


class SystemSettingsAuditDiffTests(SimpleTestCase):
    def test_changed_setting_paths_include_names_without_values(self):
        before = {
            "map": {"defaultZoom": 11},
            "systemInformation": {"contactEmail": "private@example.invalid"},
        }
        after = {
            "map": {"defaultZoom": 12},
            "systemInformation": {"contactEmail": "private@example.invalid"},
        }

        self.assertEqual(_changed_setting_paths(before, after), ["map.defaultZoom"])


class PublicMpaApiTests(SimpleTestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    @patch("apps.api.public_mpa_views.get_public_system_settings")
    @patch("apps.api.public_mpa_views.list_public_mpa_projections")
    def test_anonymous_get_returns_only_safe_public_fields(
        self, projections, settings
    ):
        settings.return_value = {"publicMap": {"showMpaInformation": True}}
        projections.return_value = [{
            "id": uuid.uuid4(),
            "name": "Public MPA",
            "mpa_type": "marine sanctuary",
            "barangay": "Poblacion",
            "status": "active",
            "date_established": date(2020, 1, 1).isoformat(),
            "public_description": "Public description",
            "public_history": None,
            "area_ha": 12.5,
            "geometry": {"type": "MultiPolygon", "coordinates": []},
            "spatial_components": [{
                "id": uuid.uuid4(),
                "name": "Public boundary",
                "component_type": "reserve",
                "parent_component_id": None,
                "display_order": 0,
                "geometry": {"type": "MultiPolygon", "coordinates": []},
                "approval_payload": {"internal": True},
                "verified_by": "private-user-id",
            }],
            "approval_payload": {"internal": True},
            "internal_notes": "private",
            "audit_metadata": {"actor": "private-user-id"},
        }]

        response = self.client.get("/api/v1/public/mpas/")

        self.assertEqual(response.status_code, 200)
        payload = response.json()[0]
        self.assertEqual(
            set(payload),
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
                "geometry",
                "spatial_components",
            },
        )
        self.assertEqual(
            set(payload["spatial_components"][0]),
            {
                "id",
                "name",
                "component_type",
                "parent_component_id",
                "display_order",
                "geometry",
            },
        )

    @patch("apps.api.public_mpa_views.get_public_system_settings")
    @patch("apps.api.public_mpa_views.list_public_mpa_projections")
    def test_public_setting_off_hides_mpas(self, projections, settings):
        settings.return_value = {"publicMap": {"showMpaInformation": False}}

        response = self.client.get("/api/v1/public/mpas/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])
        projections.assert_not_called()

    @patch("apps.api.public_mpa_views.get_public_system_settings")
    @patch("apps.api.public_mpa_views.list_public_mpa_projections")
    def test_public_setting_on_does_not_create_eligible_records(
        self, projections, settings
    ):
        settings.return_value = {"publicMap": {"showMpaInformation": True}}
        projections.return_value = []

        response = self.client.get("/api/v1/public/mpas/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

    @patch("apps.api.public_mpa_views.get_public_system_settings")
    def test_public_mpa_endpoint_rejects_mutation_methods(self, settings):
        settings.return_value = {"publicMap": {"showMpaInformation": True}}

        for method in ("post", "put", "patch", "delete"):
            with self.subTest(method=method):
                response = getattr(self.client, method)("/api/v1/public/mpas/")
                self.assertEqual(response.status_code, 405)


class PublicMpaProjectionTests(SimpleTestCase):
    def setUp(self):
        self.geometry = SimpleNamespace(
            ewkb=b"public-geometry",
            geojson='{"type":"MultiPolygon","coordinates":[]}',
        )
        self.mpa_id = uuid.uuid4()

    def component(self, *, status="current", verification="verified", geometry=None):
        version = SimpleNamespace(
            status=status,
            verification_status=verification,
            geometry=geometry or self.geometry,
            created_at="2025-01-01",
            boundary_version_id=uuid.uuid4(),
        )
        return SimpleNamespace(
            spatial_component_id=uuid.uuid4(),
            mpa=SimpleNamespace(status="active", archived_at=None),
            status="active",
            parent_component_id=None,
            name="Top-level boundary",
            component_type="reserve",
            display_order=0,
            verification_status=None,
            api_boundary_versions=[version],
            boundary=None,
        )

    def mpa(self, component):
        return SimpleNamespace(
            mpa_id=self.mpa_id,
            name="Public MPA",
            mpa_type="marine sanctuary",
            barangay="Poblacion",
            date_established=date(2020, 1, 1),
            public_description="Public description",
            public_history=None,
            api_spatial_components=[component],
        )

    @patch("apps.domain.services.publication._public_extent")
    @patch("apps.domain.services.publication.validate_boundary_geometry")
    def test_projection_reuses_verified_geometry_and_omits_workflow_metadata(
        self, validate_geometry, public_extent
    ):
        validate_geometry.return_value = SimpleNamespace(valid=True)
        public_extent.return_value = (
            {"type": "MultiPolygon", "coordinates": []},
            12.5,
        )

        projection = project_public_mpa(self.mpa(self.component()))

        self.assertEqual(projection["area_ha"], 12.5)
        self.assertEqual(
            projection["spatial_components"][0]["geometry"],
            {"type": "MultiPolygon", "coordinates": []},
        )
        self.assertNotIn("verification_status", projection)
        self.assertNotIn("approval_payload", projection)
        self.assertNotIn("audit_metadata", projection)
        self.assertEqual(public_extent.call_args.args[0][0].geometry, self.geometry)

    @patch("apps.domain.services.publication.validate_boundary_geometry")
    def test_unverified_pending_and_rejected_geometry_are_excluded(self, validate_geometry):
        validate_geometry.return_value = SimpleNamespace(valid=True)
        for status, verification in (
            ("draft", "unreviewed"),
            ("current", "unreviewed"),
            ("pending", "unreviewed"),
            ("rejected", "rejected"),
        ):
            with self.subTest(status=status):
                self.assertIsNone(
                    project_public_mpa(
                        self.mpa(self.component(status=status, verification=verification))
                    )
                )

    @patch("apps.domain.services.publication._public_extent")
    @patch("apps.domain.services.publication.validate_boundary_geometry")
    def test_child_geometry_is_displayable_but_does_not_inflate_mpa_extent(
        self, validate_geometry, public_extent
    ):
        validate_geometry.return_value = SimpleNamespace(valid=True)
        public_extent.return_value = (
            {"type": "MultiPolygon", "coordinates": []},
            12.5,
        )
        parent = self.component()
        child = self.component()
        child.spatial_component_id = uuid.uuid4()
        child.parent_component_id = parent.spatial_component_id
        child.name = "Child zone"
        child.api_boundary_versions[0].geometry = SimpleNamespace(
            ewkb=b"child-geometry",
            geojson='{"type":"MultiPolygon","coordinates":[]}',
        )
        mpa = self.mpa(parent)
        mpa.api_spatial_components.append(child)

        projection = project_public_mpa(mpa)

        self.assertIsNotNone(projection)
        public_extent.assert_called_once()
        self.assertEqual(len(public_extent.call_args.args[0]), 1)
        self.assertEqual(len(projection["spatial_components"]), 2)

    @patch("apps.domain.services.publication._public_extent")
    @patch("apps.domain.services.publication.validate_boundary_geometry")
    def test_null_verification_remains_unknown_and_is_not_labeled_verified(
        self, validate_geometry, public_extent
    ):
        validate_geometry.return_value = SimpleNamespace(valid=True)
        public_extent.return_value = (
            {"type": "MultiPolygon", "coordinates": []},
            12.5,
        )

        projection = project_public_mpa(
            self.mpa(self.component(verification=None))
        )

        self.assertIsNotNone(projection)
        self.assertNotIn("verification_status", projection)
        self.assertNotIn(
            "verification_status",
            projection["spatial_components"][0],
        )

    @patch("apps.domain.services.publication._public_extent")
    @patch("apps.domain.services.publication.validate_boundary_geometry")
    def test_ineligible_current_uses_eligible_historical_publication(
        self, validate_geometry, public_extent
    ):
        validate_geometry.return_value = SimpleNamespace(valid=True)
        historical_geometry = SimpleNamespace(
            ewkb=b"historical-geometry",
            geojson='{"type":"MultiPolygon","coordinates":[]}',
        )
        component = self.component(status="current", verification="unreviewed")
        component.api_boundary_versions.append(SimpleNamespace(
            status="historical",
            verification_status="verified",
            geometry=historical_geometry,
            created_at="2024-01-01",
            boundary_version_id=uuid.uuid4(),
        ))
        public_extent.return_value = (
            {"type": "MultiPolygon", "coordinates": []},
            10.0,
        )

        projection = project_public_mpa(self.mpa(component))

        self.assertIsNotNone(projection)
        self.assertEqual(
            public_extent.call_args.args[0][0].geometry,
            historical_geometry,
        )


class LegalResolverTests(SimpleTestCase):
    def test_single_active_ordinance_is_current(self):
        ordinance_id = uuid.uuid4()

        result = resolve_legal_state([_ordinance(ordinance_id)], [])

        self.assertEqual(result["state"], "current")
        self.assertEqual(result["current_ordinance_id"], ordinance_id)

    def test_amendment_preserves_base_and_selects_latest_context(self):
        base_id, first_id, latest_id = [uuid.uuid4() for _ in range(3)]
        records = [
            _ordinance(base_id, "amended"),
            _ordinance(first_id, date_enacted=date(2020, 1, 1)),
            _ordinance(latest_id, date_enacted=date(2022, 1, 1)),
        ]
        relations = [
            _relationship(first_id, base_id, "amends"),
            _relationship(latest_id, base_id, "amends"),
        ]

        result = resolve_legal_state(records, relations)

        self.assertEqual(result["state"], "amended")
        self.assertEqual(result["current_ordinance_id"], base_id)
        self.assertEqual(
            result["latest_amendment_context"]["ordinance_id"], latest_id
        )

    def test_amendment_effective_date_orders_context_before_enactment_date(self):
        base_id, first_id, second_id = [uuid.uuid4() for _ in range(3)]
        records = [
            _ordinance(base_id, "amended"),
            _ordinance(first_id, date_enacted=date(2020, 1, 1)),
            _ordinance(second_id, date_enacted=date(2024, 1, 1)),
        ]
        relations = [
            _relationship(
                first_id,
                base_id,
                "amends",
                effective_date=date(2025, 1, 1),
            ),
            _relationship(
                second_id,
                base_id,
                "amends",
                effective_date=date(2023, 1, 1),
            ),
        ]

        result = resolve_legal_state(records, relations)

        self.assertEqual(
            result["latest_amendment_context"]["ordinance_id"], first_id
        )

    def test_amendment_chain_resolves_to_latest_amendment_context(self):
        base_id, first_id, latest_id = [uuid.uuid4() for _ in range(3)]
        records = [
            _ordinance(base_id, "amended"),
            _ordinance(first_id, "amended", date_enacted=date(2020, 1, 1)),
            _ordinance(latest_id, date_enacted=date(2024, 1, 1)),
        ]
        relations = [
            _relationship(first_id, base_id, "amends"),
            _relationship(latest_id, first_id, "amends"),
        ]

        result = resolve_legal_state(records, relations)

        self.assertEqual(result["state"], "amended")
        self.assertEqual(result["current_ordinance_id"], base_id)
        self.assertEqual(
            result["latest_amendment_context"]["ordinance_id"], latest_id
        )

    def test_replacement_chain_resolves_to_latest_successor(self):
        first_id, second_id, latest_id = [uuid.uuid4() for _ in range(3)]
        records = [
            _ordinance(first_id, "replaced"),
            _ordinance(second_id, "replaced"),
            _ordinance(latest_id),
        ]
        relations = [
            _relationship(second_id, first_id, "replaces"),
            _relationship(latest_id, second_id, "replaces"),
        ]

        result = resolve_legal_state(records, relations)

        self.assertEqual(result["state"], "current")
        self.assertEqual(result["current_ordinance_id"], latest_id)

    def test_repeal_without_successor_has_no_current_ordinance(self):
        repealed_id, repealer_id = [uuid.uuid4() for _ in range(2)]
        records = [
            _ordinance(repealed_id, "repealed"),
            _ordinance(repealer_id),
        ]

        result = resolve_legal_state(
            records, [_relationship(repealer_id, repealed_id, "repeals")]
        )

        self.assertEqual(result["state"], "repealed")
        self.assertIsNone(result["current_ordinance_id"])

    def test_unrelated_active_chains_are_ambiguous(self):
        first_id, second_id = [uuid.uuid4() for _ in range(2)]

        result = resolve_legal_state(
            [_ordinance(first_id), _ordinance(second_id)], []
        )

        self.assertEqual(result["state"], "ambiguous")
        self.assertIsNone(result["current_ordinance_id"])
        self.assertCountEqual(
            result["candidate_ordinance_ids"], [first_id, second_id]
        )


class EcosystemRecordSerializerTests(SimpleTestCase):
    def base_data(self, **overrides):
        return {
            "ecosystem_type": "mangrove",
            "area_value": "0.0000",
            "area_unit": "hectares",
            "record_kind": "baseline",
            **overrides,
        }

    def test_baseline_accepts_zero_and_null_area_without_observation_date(self):
        serializer = EcosystemRecordCreateSerializer(data=self.base_data())

        self.assertTrue(serializer.is_valid(), serializer.errors)
        self.assertEqual(str(serializer.validated_data["area_value"]), "0.0000")
        self.assertIsNone(serializer.validated_data.get("observation_date"))

    def test_monitoring_requires_date_and_negative_area_is_rejected(self):
        no_date = EcosystemRecordCreateSerializer(
            data=self.base_data(record_kind="monitoring")
        )
        self.assertFalse(no_date.is_valid())
        self.assertIn("observation_date", no_date.errors)

        negative = EcosystemRecordCreateSerializer(
            data=self.base_data(area_value="-0.0001")
        )
        self.assertFalse(negative.is_valid())
        self.assertIn("area_value", negative.errors)

    def test_unknown_create_fields_are_rejected_and_legacy_kind_can_remain_null(self):
        unsupported = EcosystemRecordCreateSerializer(
            data=self.base_data(mpa_id=str(uuid.uuid4()))
        )
        self.assertFalse(unsupported.is_valid())
        self.assertIn("unsupported_fields", unsupported.errors)

        preserve_unknown = EcosystemRecordUpdateSerializer(
            data={"record_kind": None}
        )
        self.assertTrue(preserve_unknown.is_valid(), preserve_unknown.errors)
        self.assertIsNone(preserve_unknown.validated_data["record_kind"])

    def test_empty_update_is_rejected(self):
        serializer = EcosystemRecordUpdateSerializer(data={})

        self.assertFalse(serializer.is_valid())
        self.assertIn("non_field_errors", serializer.errors)


class ApprovalRequestSerializerTests(SimpleTestCase):
    def setUp(self):
        self.requester_id = uuid.uuid4()
        self.instance = SimpleNamespace(
            approval_request_id=uuid.uuid4(),
            request_type="mpa",
            action="archive",
            status="pending",
            requester_id=self.requester_id,
            requester=SimpleNamespace(display_name="Staff Member"),
            reviewer_id=None,
            reviewer=None,
            target_mpa_id=None,
            target_mpa=None,
            target_spatial_component_id=None,
            target_spatial_component=None,
            target_boundary_version_id=None,
            target_boundary_version=None,
            target_ordinance_id=None,
            result_mpa_id=None,
            result_spatial_component_id=None,
            result_boundary_version_id=None,
            result_ordinance_id=None,
            reason="Archive request",
            rejection_reason=None,
            decision_note=None,
            submitted_at=timezone.now(),
            reviewed_at=None,
            proposed_payload={"reason": "Archive request"},
            previous_snapshot={"status": "active"},
            approved_snapshot=None,
        )

    def test_list_response_omits_review_snapshots(self):
        data = ApprovalRequestSerializer(self.instance).data

        self.assertNotIn("proposed_payload", data)
        self.assertNotIn("previous_snapshot", data)
        self.assertNotIn("approved_snapshot", data)

    def test_detail_response_includes_review_snapshots(self):
        data = ApprovalRequestSerializer(
            self.instance, context={"include_geometry": True}
        ).data

        self.assertEqual(data["proposed_payload"], {"reason": "Archive request"})
        self.assertEqual(data["previous_snapshot"], {"status": "active"})
        self.assertIsNone(data["approved_snapshot"])


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class ApprovalListPaginationIntegrationTests(unittest.TestCase):
    def setUp(self):
        from apps.domain.models import ApprovalRequest, Role, User

        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.client = APIClient()
        now = timezone.now()
        self.admin = self._create_user(
            User, Role.objects.get(role_code="admin"), "approval-list-admin", now
        )
        self.staff = self._create_user(
            User, Role.objects.get(role_code="staff"), "approval-list-staff", now
        )
        self.other_staff = self._create_user(
            User, Role.objects.get(role_code="staff"), "approval-list-other-staff", now
        )
        self.requests = [
            ApprovalRequest.objects.create(
                approval_request_id=uuid.uuid4(),
                request_type="ordinance",
                action="create",
                requester=requester,
                status="pending",
                proposed_payload={},
                submitted_at=now,
                created_at=now,
                updated_at=now,
            )
            for requester in (self.admin, self.staff, self.other_staff)
        ]
        self._authenticate(self.admin)

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    @staticmethod
    def _create_user(user_model, role, label, now):
        return user_model.objects.create(
            user_id=uuid.uuid4(),
            role=role,
            email=f"{label}-{uuid.uuid4().hex}@example.invalid",
            display_name=label,
            status="active",
            created_at=now,
            updated_at=now,
        )

    def _authenticate(self, user):
        token = _session_access_token(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")

    def test_list_accepts_paginator_parameters_and_keeps_response_envelope(self):
        for query in (
            "",
            "?page=1",
            "?page_size=100",
            "?page=1&page_size=100",
            "?page=1&page_size=101",
        ):
            with self.subTest(query=query):
                response = self.client.get(f"/api/v1/approvals/{query}")
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(
                    set(response.json()),
                    {"count", "next", "previous", "results"},
                )
                self.assertEqual(response.json()["count"], 3)
                self.assertEqual(len(response.json()["results"]), 3)

    def test_page_size_above_limit_is_capped_by_paginator(self):
        from apps.api.pagination import OperationalPageNumberPagination

        paginator = OperationalPageNumberPagination()
        request = SimpleNamespace(query_params={"page_size": "101"})
        self.assertEqual(paginator.get_page_size(request), 100)

    def test_approval_filters_work_with_pagination(self):
        for query in (
            "?status=pending&page=1&page_size=25",
            "?request_type=ordinance&page_size=100",
            "?action=create&page=1",
            "?status=pending&request_type=ordinance&action=create&page=1&page_size=25",
        ):
            with self.subTest(query=query):
                response = self.client.get(f"/api/v1/approvals/{query}")
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(response.json()["count"], 3)

    def test_unknown_filters_remain_rejected_alongside_pagination(self):
        for query in ("?foo=bar", "?status=pending&foo=bar&page=1"):
            with self.subTest(query=query):
                response = self.client.get(f"/api/v1/approvals/{query}")
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.json(), {"unknown_filters": ["foo"]})

    def test_staff_list_is_requester_scoped_and_anonymous_is_unauthorized(self):
        self._authenticate(self.staff)
        staff_response = self.client.get(
            "/api/v1/approvals/?page=1&page_size=100"
        )
        self.assertEqual(staff_response.status_code, 200, staff_response.content)
        self.assertEqual(staff_response.json()["count"], 1)
        self.assertEqual(
            staff_response.json()["results"][0]["approval_request_id"],
            str(self.requests[1].approval_request_id),
        )

        self._authenticate(self.admin)
        admin_response = self.client.get("/api/v1/approvals/?page=1")
        self.assertEqual(admin_response.status_code, 200, admin_response.content)
        self.assertEqual(admin_response.json()["count"], 3)

        self.client.credentials()
        anonymous_response = self.client.get("/api/v1/approvals/?page=1")
        self.assertEqual(anonymous_response.status_code, 401)


class MeatAssessmentSerializerTests(SimpleTestCase):
    def test_create_and_update_reject_client_owned_lifecycle_and_actor_fields(self):
        create_data = {
            "mpa_id": str(uuid.uuid4()),
            "assessment_date": "2026-01-01",
            "evaluator_name": "Staff",
            "status": "reviewed",
            "submitted_by": str(uuid.uuid4()),
            "reviewed_by": str(uuid.uuid4()),
        }
        create_serializer = MeatAssessmentCreateSerializer(data=create_data)
        self.assertFalse(create_serializer.is_valid())
        self.assertIn("unsupported_fields", create_serializer.errors)

        update_serializer = MeatAssessmentUpdateSerializer(
            data={"status": "reviewed", "reviewed_by": str(uuid.uuid4())}
        )
        self.assertFalse(update_serializer.is_valid())
        self.assertIn("unsupported_fields", update_serializer.errors)

    def test_response_write_rejects_actor_and_status_fields(self):
        serializer = MeatResponsesWriteSerializer(
            data={
                "responses": [{"item_code": "1.1.1", "actual_points": 1}],
                "submitted_by": str(uuid.uuid4()),
                "status": "reviewed",
            }
        )
        self.assertFalse(serializer.is_valid())
        self.assertIn("unsupported_fields", serializer.errors)


class FieldIncidentSerializerTests(SimpleTestCase):
    def test_write_serializers_reject_client_owned_fields(self):
        create = IncidentCreateSerializer(
            data={
                "status": "Resolved",
                "review_status": "approved",
                "reported_by": str(uuid.uuid4()),
                "reviewed_by": str(uuid.uuid4()),
            }
        )
        self.assertFalse(create.is_valid())
        self.assertIn("unsupported_fields", create.errors)

        update = IncidentUpdateSerializer(data={"review_feedback": "Spoofed"})
        self.assertFalse(update.is_valid())
        self.assertIn("unsupported_fields", update.errors)

    def test_location_coordinates_are_paired_and_range_checked(self):
        missing_longitude = IncidentCreateSerializer(data={"latitude": 10})
        self.assertFalse(missing_longitude.is_valid())
        self.assertIn("location", missing_longitude.errors)

        out_of_range = IncidentCreateSerializer(
            data={"latitude": 91, "longitude": 120}
        )
        self.assertFalse(out_of_range.is_valid())
        self.assertIn("latitude", out_of_range.errors)


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class FieldIncidentWorkflowIntegrationTests(unittest.TestCase):
    def setUp(self):
        from apps.domain.models import Mpa, Role

        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.client = APIClient()
        now = timezone.now()
        self.admin = self._create_user(Role.objects.get(role_code="admin"), "incident-admin", now)
        self.staff = self._create_user(Role.objects.get(role_code="staff"), "incident-staff", now)
        self.other_staff = self._create_user(
            Role.objects.get(role_code="staff"), "incident-other-staff", now
        )
        self.mpa = Mpa.objects.create(
            mpa_id=uuid.uuid4(),
            name=f"Incident Integration MPA {uuid.uuid4().hex[:8]}",
            mpa_type="marine sanctuary",
            barangay="Poblacion",
            status="active",
            date_established=date(2010, 1, 1),
            created_at=now,
            updated_at=now,
        )
        self.archived_mpa = Mpa.objects.create(
            mpa_id=uuid.uuid4(),
            name=f"Archived Incident Integration MPA {uuid.uuid4().hex[:8]}",
            mpa_type="marine sanctuary",
            barangay="Poblacion",
            status="archived",
            date_established=date(2010, 1, 1),
            archived_at=now,
            created_at=now,
            updated_at=now,
        )

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    @staticmethod
    def _create_user(role, label, now):
        from apps.domain.models import User

        return User.objects.create(
            user_id=uuid.uuid4(),
            role=role,
            email=f"{label}-{uuid.uuid4().hex}@example.invalid",
            display_name=label,
            status="active",
            created_at=now,
            updated_at=now,
        )

    def _authenticate(self, user):
        token = _session_access_token(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")

    def test_staff_admin_lifecycle_privacy_and_audit(self):
        from apps.domain.models import AuditLog

        self._authenticate(self.staff)
        spoofed = self.client.post(
            "/api/v1/incidents/",
            {"reported_by": str(self.admin.user_id), "review_status": "approved"},
            format="json",
        )
        self.assertEqual(spoofed.status_code, 400)
        self.assertEqual(self.client.post("/api/v1/incidents/", {}, format="json").status_code, 201)
        incident_id = self.client.get("/api/v1/incidents/").json()[0]["incident_id"]
        self.assertEqual(
            self.client.post(
                f"/api/v1/incidents/{incident_id}/approve/", {}, format="json"
            ).status_code,
            403,
        )
        public_drafts = self.client.get("/api/v1/public/incidents/")
        self.assertNotIn(
            str(self.mpa.mpa_id),
            {item["mpa_id"] for item in public_drafts.json()["mpas"]},
        )

        self._authenticate(self.other_staff)
        self.assertEqual(self.client.get("/api/v1/incidents/").json(), [])
        self.assertEqual(
            self.client.get(f"/api/v1/incidents/{incident_id}/").status_code,
            404,
        )

        self._authenticate(self.staff)
        self.assertEqual(
            self.client.post(
                f"/api/v1/incidents/{incident_id}/submit/", {}, format="json"
            ).status_code,
            400,
        )
        saved = self.client.patch(
            f"/api/v1/incidents/{incident_id}/",
            {
                "mpa_id": str(self.mpa.mpa_id),
                "violation_type": "Illegal fishing",
                "severity": "High",
                "priority": "HIGH",
                "report_source": "staff_observation",
                "location_certainty": "exact",
                "latitude": 9.75,
                "longitude": 118.75,
                "incident_narrative": "Observed activity during patrol.",
                "suspects": "One vessel",
            },
            format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.content)
        self.assertEqual(saved.json()["latitude"], 9.75)
        self.assertEqual(saved.json()["longitude"], 118.75)
        submitted = self.client.post(
            f"/api/v1/incidents/{incident_id}/submit/", {}, format="json"
        )
        self.assertEqual(submitted.status_code, 200, submitted.content)
        self.assertEqual(submitted.json()["review_status"], "pending_review")

        self._authenticate(self.admin)
        returned = self.client.post(
            f"/api/v1/incidents/{incident_id}/return/",
            {"feedback": "Clarify the patrol source."},
            format="json",
        )
        self.assertEqual(returned.status_code, 200, returned.content)
        self.assertEqual(returned.json()["review_status"], "returned")

        self._authenticate(self.staff)
        resubmitted = self.client.post(
            f"/api/v1/incidents/{incident_id}/submit/", {}, format="json"
        )
        self.assertEqual(resubmitted.status_code, 200, resubmitted.content)
        self._authenticate(self.admin)
        approved = self.client.post(
            f"/api/v1/incidents/{incident_id}/approve/", {}, format="json"
        )
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertEqual(approved.json()["review_status"], "approved")

        public = self.client.get(
            f"/api/v1/public/mpas/{self.mpa.mpa_id}/incidents/"
        )
        self.assertEqual(public.status_code, 200, public.content)
        public_incident = public.json()["incidents"][0]
        self.assertEqual(public_incident["general_location"], f"General area within {self.mpa.name}")
        self.assertNotIn("latitude", public_incident)
        self.assertNotIn("longitude", public_incident)
        self.assertNotIn("suspects", public_incident)
        self.assertNotIn("incident_narrative", public_incident)
        self.assertEqual(
            self.client.get(
                f"/api/v1/public/mpas/{self.archived_mpa.mpa_id}/incidents/"
            ).status_code,
            404,
        )

        self._authenticate(self.staff)
        investigating = self.client.post(
            f"/api/v1/incidents/{incident_id}/status/",
            {"status": "Investigating"},
            format="json",
        )
        self.assertEqual(investigating.status_code, 200, investigating.content)
        resolved = self.client.post(
            f"/api/v1/incidents/{incident_id}/status/",
            {"status": "Resolved"},
            format="json",
        )
        self.assertEqual(resolved.status_code, 200, resolved.content)
        self._authenticate(self.admin)
        archived = self.client.post(
            f"/api/v1/incidents/{incident_id}/status/",
            {"status": "Archived"},
            format="json",
        )
        self.assertEqual(archived.status_code, 200, archived.content)
        self.assertEqual(archived.json()["status"], "Archived")

        self.assertTrue(
            AuditLog.objects.filter(
                entity_id=incident_id,
                actor_user=self.staff,
                action="field_incident_submitted",
            ).exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(
                entity_id=incident_id,
                actor_user=self.admin,
                action="field_incident_approved",
            ).exists()
        )


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class MeatAssessmentWorkflowIntegrationTests(unittest.TestCase):
    def setUp(self):
        from apps.domain.models import Mpa, Role, User

        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.client = APIClient()
        now = timezone.now()
        self.admin = self._create_user(Role.objects.get(role_code="admin"), "admin", now)
        self.staff = self._create_user(Role.objects.get(role_code="staff"), "staff", now)
        self.other_staff = self._create_user(
            Role.objects.get(role_code="staff"), "other-staff", now
        )
        self.mpa = Mpa.objects.create(
            mpa_id=uuid.uuid4(),
            name="MEAT Integration MPA",
            mpa_type="marine sanctuary",
            barangay="Poblacion",
            status="active",
            date_established=date(2010, 1, 1),
            created_at=now,
            updated_at=now,
        )

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    @staticmethod
    def _create_user(role, label, now):
        from apps.domain.models import User

        return User.objects.create(
            user_id=uuid.uuid4(),
            role=role,
            email=f"{label}-{uuid.uuid4().hex}@example.invalid",
            display_name=label,
            status="active",
            created_at=now,
            updated_at=now,
        )

    def _authenticate(self, user):
        token = _session_access_token(user)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")

    def test_staff_owned_lifecycle_and_public_projection(self):
        from apps.domain.models import MeatItem

        catalog = list(MeatItem.objects.order_by("sequence_number", "meat_item_id"))
        self.assertEqual(len(catalog), 48, "The authoritative MEAT catalog must be seeded.")
        payload = {
            "mpa_id": str(self.mpa.mpa_id),
            "assessment_date": "2026-01-01",
            "evaluator_name": "Integration Staff",
        }

        self._authenticate(self.staff)
        self.assertEqual(self.client.get("/api/v1/meat-items/").status_code, 200)
        spoofed = self.client.post(
            "/api/v1/meat-assessments/",
            {**payload, "status": "reviewed", "submitted_by": str(self.admin.user_id)},
            format="json",
        )
        self.assertEqual(spoofed.status_code, 400)
        created = self.client.post(
            "/api/v1/meat-assessments/", payload, format="json"
        )
        self.assertEqual(created.status_code, 201, created.content)
        assessment_id = created.json()["assessment_id"]
        self.assertEqual(created.json()["status"], "draft")
        self.assertEqual(created.json()["submitted_by_id"], str(self.staff.user_id))

        self._authenticate(self.other_staff)
        self.assertEqual(self.client.get("/api/v1/meat-assessments/").json(), [])
        self.assertEqual(
            self.client.get(f"/api/v1/meat-assessments/{assessment_id}/").status_code,
            404,
        )

        self._authenticate(self.staff)
        self.assertEqual(
            self.client.post(
                f"/api/v1/meat-assessments/{assessment_id}/submit/", {}, format="json"
            ).status_code,
            400,
        )
        invalid_response = self.client.put(
            f"/api/v1/meat-assessments/{assessment_id}/responses/",
            {"responses": [{"item_code": catalog[0].item_code, "actual_points": 2}]},
            format="json",
        )
        self.assertEqual(invalid_response.status_code, 400)
        responses = [
            {
                "item_code": item.item_code,
                "actual_points": item.max_points,
                "remarks": "verified",
            }
            for item in catalog
        ]
        saved = self.client.put(
            f"/api/v1/meat-assessments/{assessment_id}/responses/",
            {"responses": responses},
            format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.content)
        self.assertEqual(saved.json()["result"]["total_cumulative_score"], 84)
        submitted = self.client.post(
            f"/api/v1/meat-assessments/{assessment_id}/submit/", {}, format="json"
        )
        self.assertEqual(submitted.status_code, 200, submitted.content)
        self.assertEqual(submitted.json()["status"], "submitted")

        self._authenticate(self.admin)
        returned = self.client.post(
            f"/api/v1/meat-assessments/{assessment_id}/return/",
            {"reason": "Add supporting evidence."},
            format="json",
        )
        self.assertEqual(returned.status_code, 200, returned.content)
        self.assertEqual(returned.json()["status"], "returned")

        self._authenticate(self.staff)
        updated = self.client.patch(
            f"/api/v1/meat-assessments/{assessment_id}/",
            {"notes": "Revised context."},
            format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(updated.json()["admin_feedback"], "Add supporting evidence.")
        self.assertEqual(
            self.client.post(
                f"/api/v1/meat-assessments/{assessment_id}/submit/", {}, format="json"
            ).json()["status"],
            "submitted",
        )

        self._authenticate(self.admin)
        reviewed = self.client.post(
            f"/api/v1/meat-assessments/{assessment_id}/review/", {}, format="json"
        )
        self.assertEqual(reviewed.status_code, 200, reviewed.content)
        self.assertEqual(reviewed.json()["status"], "reviewed")

        public = self.client.get("/api/v1/public/meat-effectiveness/")
        self.assertEqual(public.status_code, 200, public.content)
        projection = next(
            item for item in public.json() if item["mpa_id"] == str(self.mpa.mpa_id)
        )
        self.assertEqual(
            projection["result"]["management_level_achieved"], "Institutionalized"
        )
        self.assertEqual(len(projection["result"]["management_focus_scores"]), 9)
        self.assertEqual(
            {
                focus: score["max"]
                for focus, score in projection["result"]["management_focus_scores"].items()
            },
            {
                "management-plan": 9,
                "management-body": 11,
                "legal-instrument": 5,
                "community-participation": 2,
                "financing": 12,
                "iec": 7,
                "enforcement": 20,
                "monitoring-evaluation": 16,
                "site-development": 2,
            },
        )
        self.assertNotIn("responses", projection)
        self.assertNotIn("submitted_by_id", projection)
        self.assertNotIn("reviewed_by_id", projection)


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class OperationalReadApiIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.client = APIClient()
        self.admin_id = uuid.uuid4()
        self.staff_id = uuid.uuid4()
        self.mpa_id, self.archived_mpa_id = [uuid.uuid4() for _ in range(2)]
        self.base_ordinance_id, self.amendment_id = [uuid.uuid4() for _ in range(2)]
        self.parent_component_id, self.child_component_id = [
            uuid.uuid4() for _ in range(2)
        ]
        self.no_current_component_id = uuid.uuid4()
        self.current_version_id, self.historical_version_id, self.rejected_version_id = [
            uuid.uuid4() for _ in range(3)
        ]
        self.global_rule_id, self.parent_rule_id, self.child_rule_id = [
            uuid.uuid4() for _ in range(3)
        ]
        self.relationship_id = uuid.uuid4()
        self._create_fixtures()

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def _create_fixtures(self):
        from apps.domain.models import Role

        admin_role_id = Role.objects.get(role_code="admin").role_id
        staff_role_id = Role.objects.get(role_code="staff").role_id
        now = timezone.now()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users "
                "(user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, %s, 'active'), (%s, %s, %s, %s, 'active')",
                [
                    self.admin_id,
                    admin_role_id,
                    f"{self.admin_id}@example.invalid",
                    "API Admin",
                    self.staff_id,
                    staff_role_id,
                    f"{self.staff_id}@example.invalid",
                    "API Staff",
                ],
            )
            cursor.execute(
                "INSERT INTO mpas "
                "(mpa_id, name, mpa_type, barangay, status, date_established, archived_at) "
                "VALUES (%s, 'Read API MPA', 'marine sanctuary', 'Poblacion', "
                "'active', DATE '2020-01-01', NULL), "
                "(%s, 'Archived API MPA', 'marine reserve', 'San Isidro', "
                "'archived', DATE '2010-01-01', %s)",
                [self.mpa_id, self.archived_mpa_id, now],
            )
            cursor.execute(
                "INSERT INTO ordinances "
                "(ordinance_id, ordinance_number, title, issuing_body, legal_status) "
                "VALUES (%s, 'ORD-101', 'Sanctuary Establishment', 'Municipal Council', "
                "'amended'), (%s, 'ORD-102', 'Sanctuary Amendment', 'Municipal Council', "
                "'active')",
                [self.base_ordinance_id, self.amendment_id],
            )
            cursor.execute(
                "INSERT INTO ordinance_mpas (ordinance_id, mpa_id, is_primary) "
                "VALUES (%s, %s, true), (%s, %s, false)",
                [
                    self.base_ordinance_id,
                    self.mpa_id,
                    self.amendment_id,
                    self.mpa_id,
                ],
            )
            cursor.execute(
                "INSERT INTO ordinance_relationships "
                "(relationship_id, source_ordinance_id, target_ordinance_id, "
                "relationship_type, verification_status, effective_date, note) "
                "VALUES (%s, %s, %s, 'amends', 'verified', DATE '2022-01-01', "
                "'Amends the establishment ordinance')",
                [self.relationship_id, self.amendment_id, self.base_ordinance_id],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, parent_component_id, "
                "source_ordinance_id, name, component_type, boundary, "
                "display_order, status, retired_at) "
                "VALUES "
                "(%s, %s, NULL, %s, 'Outer Sanctuary', 'reserve', "
                "ST_GeomFromText('MULTIPOLYGON(((100 1, 101 1, 101 2, 100 2, 100 1)))', 4326), "
                "1, 'active', NULL), "
                "(%s, %s, %s, %s, 'Retired No-Take Zone', 'zone', NULL, "
                "2, 'retired', %s), "
                "(%s, %s, NULL, %s, 'Former Coastline Component', 'reserve', NULL, "
                "3, 'retired', %s)",
                [
                    self.parent_component_id,
                    self.mpa_id,
                    self.base_ordinance_id,
                    self.child_component_id,
                    self.mpa_id,
                    self.parent_component_id,
                    self.amendment_id,
                    now,
                    self.no_current_component_id,
                    self.mpa_id,
                    self.base_ordinance_id,
                    now,
                ],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions "
                "(boundary_version_id, spatial_component_id, geometry, status, "
                "verification_status, source_ordinance_id, effective_date, "
                "declared_area_ha, verified_by, verified_at, source_checked) "
                "VALUES "
                "(%s, %s, ST_GeomFromText('MULTIPOLYGON(((121 9, 122 9, "
                "122 10, 121 10, 121 9)))', 4326), 'current', 'unreviewed', "
                "%s, DATE '2022-01-01', 12.5, NULL, NULL, NULL), "
                "(%s, %s, ST_GeomFromText('MULTIPOLYGON(((120 8, 121 8, "
                "121 9, 120 9, 120 8)))', 4326), 'historical', 'verified', "
                "%s, DATE '2020-01-01', 11.5, NULL, NULL, true), "
                "(%s, %s, NULL, 'rejected', 'rejected', %s, NULL, NULL, "
                "NULL, NULL, false)",
                [
                    self.current_version_id,
                    self.parent_component_id,
                    self.amendment_id,
                    self.historical_version_id,
                    self.parent_component_id,
                    self.base_ordinance_id,
                    self.rejected_version_id,
                    self.parent_component_id,
                    self.amendment_id,
                ],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions "
                "(boundary_version_id, spatial_component_id, geometry, status) "
                "VALUES (%s, %s, "
                "ST_GeomFromText('MULTIPOLYGON(((121 9, 121.1 9, "
                "121.1 9.1, 121 9.1, 121 9)))', 4326), 'current')",
                [uuid.uuid4(), self.child_component_id],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions "
                "(boundary_version_id, spatial_component_id, geometry, status) "
                "VALUES (%s, %s, "
                "ST_GeomFromText('MULTIPOLYGON(((119 7, 119.1 7, "
                "119.1 7.1, 119 7.1, 119 7)))', 4326), 'historical')",
                [uuid.uuid4(), self.no_current_component_id],
            )
            cursor.execute(
                "INSERT INTO ordinance_rules "
                "(rule_id, ordinance_id, spatial_component_id, rule_type, description) "
                "VALUES "
                "(%s, %s, NULL, 'permitted', 'MPA-wide swimming'), "
                "(%s, %s, %s, 'prohibited', 'No-take in parent component'), "
                "(%s, %s, %s, 'conditional', 'Child-only activity')",
                [
                    self.global_rule_id,
                    self.base_ordinance_id,
                    self.parent_rule_id,
                    self.base_ordinance_id,
                    self.parent_component_id,
                    self.child_rule_id,
                    self.base_ordinance_id,
                    self.child_component_id,
                ],
            )

    def _authenticate(self, user_id):
        token = _session_access_token(user_id)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")

    def test_audit_log_read_is_admin_only_and_returns_backend_history(self):
        from apps.domain.models import AuditLog

        self.assertEqual(self.client.get("/api/v1/audit-logs/").status_code, 401)
        self._authenticate(self.staff_id)
        self.assertEqual(self.client.get("/api/v1/audit-logs/").status_code, 403)

        audit_id = uuid.uuid4()
        AuditLog.objects.create(
            audit_log_id=audit_id,
            actor_user_id=self.admin_id,
            action="mpa_updated",
            entity_type="mpa",
            entity_id=self.mpa_id,
            mpa_id=self.mpa_id,
            status="success",
            module="MPA System",
            target_label="Read API MPA",
            details="Metadata updated.",
            created_at=timezone.now(),
        )
        self._authenticate(self.admin_id)
        response = self.client.get("/api/v1/audit-logs/")

        self.assertEqual(response.status_code, 200)
        record = next(item for item in response.data["results"] if item["id"] == str(audit_id))
        self.assertEqual(record["user"], f"{self.admin_id}@example.invalid")
        self.assertEqual(record["role"], "admin")
        self.assertEqual(record["action"], "mpa_updated")
        self.assertEqual(record["mpaId"], str(self.mpa_id))
        self.assertEqual(record["mpaName"], "Read API MPA")
        self.assertEqual(record["status"], "success")

    def test_operational_reads_require_admin_or_staff_and_mpa_writes_require_admin(self):
        self.assertEqual(
            self.client.get("/api/v1/mpas/").status_code,
            401,
        )
        self.assertEqual(
            self.client.post(
                f"/api/v1/mpas/{self.mpa_id}/components/",
                {},
                format="json",
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/v1/components/{self.parent_component_id}/",
                {},
                format="json",
            ).status_code,
            401,
        )
        self._authenticate(self.staff_id)
        self.assertEqual(self.client.get("/api/v1/mpas/").status_code, 200)
        self.assertEqual(self.client.get("/api/v1/ordinances/").status_code, 200)
        self.assertEqual(
            self.client.post("/api/v1/mpas/", {}).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(f"/api/v1/mpas/{self.mpa_id}/", {}).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                f"/api/v1/mpas/{self.mpa_id}/components/",
                {},
                format="json",
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/v1/components/{self.child_component_id}/",
                {},
                format="json",
            ).status_code,
            403,
        )
        self._authenticate(self.admin_id)
        self.assertEqual(self.client.get("/api/v1/mpas/").status_code, 200)
        self.assertEqual(self.client.put("/api/v1/mpas/").status_code, 405)
        self.assertEqual(self.client.delete("/api/v1/mpas/").status_code, 405)
        self.assertEqual(self.client.put(f"/api/v1/mpas/{self.mpa_id}/").status_code, 405)
        self.assertEqual(self.client.delete(f"/api/v1/mpas/{self.mpa_id}/").status_code, 405)

    def test_admin_ordinance_commands_persist_metadata_rules_associations_and_lifecycle(self):
        from apps.domain.models import AuditLog, Ordinance, OrdinanceRule

        payload = {
            "ordinance_number": "ORD-CMD-1",
            "title": "Command Test Ordinance",
            "issuing_body": "Municipal Council",
            "legal_status": "repealed",
            "summary": "Initial summary",
            "date_enacted": "2024-01-02",
            "source_reference": "Municipal archive, Book 3",
        }
        self._authenticate(self.staff_id)
        self.assertEqual(
            self.client.post("/api/v1/ordinances/", payload, format="json").status_code,
            403,
        )

        self._authenticate(self.admin_id)
        created = self.client.post("/api/v1/ordinances/", payload, format="json")
        self.assertEqual(created.status_code, 201, created.content)
        ordinance_id = uuid.UUID(created.json()["ordinance_id"])
        self.assertEqual(created.json()["legal_status"], "repealed")
        self.assertEqual(created.json()["lifecycle_status"], "active")
        self.assertEqual(created.json()["source_reference"], payload["source_reference"])

        record = Ordinance.objects.get(ordinance_id=ordinance_id)
        self.assertEqual(record.created_by_id, self.admin_id)
        self.assertEqual(
            AuditLog.objects.filter(
                ordinance_id=ordinance_id,
                action="ordinance_created",
                actor_user_id=self.admin_id,
            ).count(),
            1,
        )

        association = self.client.post(
            f"/api/v1/ordinances/{ordinance_id}/mpas/",
            {
                "mpa_id": str(self.mpa_id),
                "relationship_scope": "entire_mpa",
                "is_primary": True,
            },
            format="json",
        )
        self.assertEqual(association.status_code, 201, association.content)
        self.assertEqual(association.json()["mpa"]["mpa_id"], str(self.mpa_id))
        self.assertEqual(
            self.client.post(
                f"/api/v1/ordinances/{ordinance_id}/mpas/",
                {
                    "mpa_id": str(self.mpa_id),
                    "relationship_scope": "entire_mpa",
                },
                format="json",
            ).status_code,
            409,
        )

        section = self.client.post(
            f"/api/v1/ordinances/{ordinance_id}/sections/",
            {
                "section_label": "Section 1",
                "sequence_number": 0,
                "content": "The protected area is established.",
            },
            format="json",
        )
        self.assertEqual(section.status_code, 201, section.content)
        rule = self.client.post(
            f"/api/v1/ordinances/{ordinance_id}/rules/",
            {
                "rule_type": "prohibited",
                "description": "Fishing is prohibited.",
                "scope_type": "entire_mpa",
                "section_id": section.json()["section_id"],
                "icon_key": "no-fishing",
            },
            format="json",
        )
        self.assertEqual(rule.status_code, 201, rule.content)
        self.assertEqual(rule.json()["icon_key"], "no-fishing")
        self.assertEqual(
            OrdinanceRule.objects.get(rule_id=rule.json()["rule_id"]).section_id,
            uuid.UUID(section.json()["section_id"]),
        )

        updated = self.client.patch(
            f"/api/v1/ordinances/{ordinance_id}/",
            {"legal_status": "amended", "summary": "Updated summary"},
            format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(updated.json()["legal_status"], "amended")
        self.assertEqual(updated.json()["lifecycle_status"], "active")
        self.assertEqual(updated.json()["summary"], "Updated summary")

        retired = self.client.post(
            f"/api/v1/ordinances/{ordinance_id}/retire/",
            {"reason": "Administrative duplicate"},
            format="json",
        )
        self.assertEqual(retired.status_code, 200, retired.content)
        self.assertEqual(retired.json()["lifecycle_status"], "retired")
        self.assertEqual(
            self.client.get(f"/api/v1/ordinances/{ordinance_id}/").json()["legal_status"],
            "amended",
        )
        reactivated = self.client.post(
            f"/api/v1/ordinances/{ordinance_id}/reactivate/",
            {},
            format="json",
        )
        self.assertEqual(reactivated.status_code, 200, reactivated.content)
        self.assertEqual(reactivated.json()["lifecycle_status"], "active")
        self.assertEqual(
            AuditLog.objects.filter(
                ordinance_id=ordinance_id,
                action="ordinance_retired",
                actor_user_id=self.admin_id,
            ).count(),
            1,
        )

    def test_admin_can_create_and_update_mpa_metadata_with_audit_and_readback(self):
        from apps.domain.models import AuditLog, Mpa

        self._authenticate(self.admin_id)
        created = self.client.post(
            "/api/v1/mpas/",
            {
                "name": "New Metadata MPA",
                "mpa_type": "marine sanctuary",
                "barangay": "San Isidro",
                "location_description": "North coast",
                "date_established": "2024-06-01",
                "public_description": "Protected coastal waters",
                "public_history": "Established by local ordinance",
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        payload = created.json()
        created_id = uuid.UUID(payload["id"])
        self.assertEqual(payload["name"], "New Metadata MPA")
        self.assertEqual(payload["component_count"], 0)
        self.assertNotIn("geometry", payload)
        self.assertEqual(
            self.client.get(f"/api/v1/mpas/{created_id}/").json()["public_history"],
            "Established by local ordinance",
        )
        record = Mpa.objects.get(mpa_id=created_id)
        self.assertEqual(record.created_by_id, self.admin_id)
        self.assertEqual(record.status, "active")
        self.assertEqual(
            AuditLog.objects.filter(mpa_id=created_id, action="mpa_created").count(),
            1,
        )

        updated = self.client.patch(
            f"/api/v1/mpas/{created_id}/",
            {"name": "Updated Metadata MPA", "barangay": "New Barangay"},
            format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(updated.json()["id"], str(created_id))
        self.assertEqual(updated.json()["name"], "Updated Metadata MPA")
        self.assertEqual(updated.json()["barangay"], "New Barangay")
        self.assertEqual(
            AuditLog.objects.filter(
                mpa_id=created_id, action="mpa_metadata_updated"
            ).count(),
            1,
        )
        self.assertEqual(
            AuditLog.objects.get(
                mpa_id=created_id, action="mpa_metadata_updated"
            ).actor_user_id,
            self.admin_id,
        )

    def test_mpa_commands_reject_unsupported_types_and_system_fields(self):
        from apps.domain.models import Mpa

        self._authenticate(self.admin_id)
        invalid_type = self.client.post(
            "/api/v1/mpas/",
            {"name": "Invalid Type MPA", "mpa_type": "multiple-use"},
            format="json",
        )
        self.assertEqual(invalid_type.status_code, 400)
        self.assertIn("mpa_type_unsupported", str(invalid_type.json()))
        self.assertFalse(Mpa.objects.filter(name="Invalid Type MPA").exists())

        for field in ("status", "created_by", "created_at", "geometry", "mpa_id"):
            response = self.client.post(
                "/api/v1/mpas/",
                {
                    "name": "Blocked Field MPA",
                    "mpa_type": "marine sanctuary",
                    field: "unexpected",
                },
                format="json",
            )
            self.assertEqual(response.status_code, 400, field)
            self.assertIn(field, str(response.json()))

        blocked_update = self.client.patch(
            f"/api/v1/mpas/{self.mpa_id}/",
            {"status": "archived"},
            format="json",
        )
        self.assertEqual(blocked_update.status_code, 400)
        self.assertEqual(Mpa.objects.get(mpa_id=self.mpa_id).status, "active")

    def test_metadata_update_preserves_existing_legacy_type_without_reclassifying_zone_types(self):
        from apps.domain.models import Mpa

        self._authenticate(self.admin_id)
        Mpa.objects.filter(mpa_id=self.mpa_id).update(mpa_type="core")
        unchanged_legacy_type = self.client.patch(
            f"/api/v1/mpas/{self.mpa_id}/",
            {"name": "Renamed without reclassifying"},
            format="json",
        )
        self.assertEqual(unchanged_legacy_type.status_code, 200)
        self.assertEqual(unchanged_legacy_type.json()["mpa_type"], "core")

        rejected_zone_type = self.client.patch(
            f"/api/v1/mpas/{self.mpa_id}/",
            {"mpa_type": "multiple-use"},
            format="json",
        )
        self.assertEqual(rejected_zone_type.status_code, 400)
        self.assertEqual(Mpa.objects.get(mpa_id=self.mpa_id).mpa_type, "core")

    def test_archived_mpa_metadata_requires_reactivation_before_editing(self):
        self._authenticate(self.admin_id)
        response = self.client.patch(
            f"/api/v1/mpas/{self.archived_mpa_id}/",
            {"name": "Changed archived metadata"},
            format="json",
        )
        self.assertEqual(response.status_code, 409)

    def test_mpa_list_filters_paginates_and_omits_geometry(self):
        self._authenticate(self.staff_id)
        response = self.client.get("/api/v1/mpas/?page_size=1")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["count"], 2)
        self.assertEqual(len(payload["results"]), 1)
        self.assertNotIn("geometry", payload["results"][0])
        self.assertEqual(
            self.client.get(
                "/api/v1/mpas/?lifecycle_status=archived"
            ).json()["count"],
            1,
        )
        self.assertEqual(
            self.client.get("/api/v1/mpas/?search=Read%20API").json()["count"],
            1,
        )
        self.assertEqual(
            self.client.get(
                "/api/v1/mpas/?mpa_type=marine%20sanctuary&barangay=Poblacion"
            ).json()["count"],
            1,
        )
        self.assertEqual(
            self.client.get("/api/v1/mpas/?status=not-a-status").status_code,
            400,
        )
        detail = self.client.get(f"/api/v1/mpas/{self.mpa_id}/")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["component_count"], 3)
        self.assertNotIn("geometry", detail.json())

    def test_component_reads_include_retired_and_preserve_parent_ids(self):
        self._authenticate(self.staff_id)
        response = self.client.get(
            f"/api/v1/mpas/{self.mpa_id}/components/"
        )

        self.assertEqual(response.status_code, 200)
        components = response.json()["results"]
        self.assertEqual(len(components), 3)
        child = next(
            component
            for component in components
            if component["component_id"] == str(self.child_component_id)
        )
        self.assertEqual(child["parent_component_id"], str(self.parent_component_id))
        self.assertEqual(child["status"], "retired")
        self.assertEqual(
            self.client.get(
                f"/api/v1/mpas/{self.mpa_id}/components/?lifecycle_status=active"
            ).json()["count"],
            1,
        )
        self.assertEqual(
            [component["display_order"] for component in components],
            [1, 2, 3],
        )
        detail = self.client.get(
            f"/api/v1/components/{self.child_component_id}/"
        )
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["status"], "retired")
        self.assertNotIn("boundary", detail.json())
        self.assertEqual(
            self.client.get(f"/api/v1/components/{uuid.uuid4()}/").status_code,
            404,
        )

    def test_admin_component_commands_create_update_and_preserve_boundary_history(self):
        from apps.domain.models import AuditLog, MpaComponentBoundaryVersion, MpaSpatialComponent

        self._authenticate(self.admin_id)
        created = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/components/",
            {
                "name": "New Reserve",
                "component_type": "reserve",
                "parent_component_id": None,
                "display_order": 5,
                "zone_name": "Outer",
                "site_name": "North Reef",
                "boundary_description": "Initial description",
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        created_payload = created.json()
        component_id = uuid.UUID(created_payload["component_id"])
        self.assertEqual(created_payload["mpa_id"], str(self.mpa_id))
        self.assertIsNone(created_payload["parent_component_id"])
        self.assertEqual(created_payload["display_order"], 5)
        self.assertEqual(created_payload["status"], "active")
        self.assertEqual(created_payload["zone_name"], "Outer")
        self.assertNotIn("geometry", created_payload)

        top_level = MpaSpatialComponent.objects.get(pk=component_id)
        self.assertEqual(top_level.parent_component_id, None)
        self.assertEqual(top_level.geometry_status, "candidate")
        self.assertEqual(top_level.verification_status, "unreviewed")
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id=component_id
            ).count(),
            0,
        )
        self.assertEqual(
            self.client.get(
                f"/api/v1/components/{component_id}/current-boundary/"
            ).status_code,
            404,
        )
        create_audit = AuditLog.objects.get(
            entity_id=component_id,
            action="spatial_component_created",
        )
        self.assertEqual(create_audit.actor_user_id, self.admin_id)
        self.assertEqual(create_audit.mpa_id, self.mpa_id)

        child = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/components/",
            {
                "name": "Inner Zone",
                "component_type": "zone",
                "parent_component_id": str(component_id),
                "display_order": 6,
            },
            format="json",
        )
        self.assertEqual(child.status_code, 201, child.content)
        child_id = uuid.UUID(child.json()["component_id"])
        self.assertEqual(child.json()["parent_component_id"], str(component_id))

        updated = self.client.patch(
            f"/api/v1/components/{child_id}/",
            {
                "name": "Renamed Inner Zone",
                "display_order": 2,
                "boundary_description": "Updated metadata only",
            },
            format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(updated.json()["component_id"], str(child_id))
        self.assertEqual(updated.json()["mpa_id"], str(self.mpa_id))
        self.assertEqual(updated.json()["name"], "Renamed Inner Zone")
        self.assertEqual(updated.json()["display_order"], 2)
        self.assertEqual(updated.json()["parent_component_id"], str(component_id))
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id__in=(component_id, child_id)
            ).count(),
            0,
        )
        self.assertEqual(
            AuditLog.objects.filter(
                entity_id=child_id,
                action="spatial_component_metadata_updated",
                actor_user_id=self.admin_id,
            ).count(),
            1,
        )
        self.assertEqual(
            self.client.get(
                f"/api/v1/mpas/{self.mpa_id}/components/"
            ).json()["count"],
            5,
        )
        readback = self.client.get(
            f"/api/v1/mpas/{self.mpa_id}/components/"
        ).json()["results"]
        self.assertIn(
            (
                child_id,
                "Renamed Inner Zone",
            ),
            {
                (uuid.UUID(row["component_id"]), row["name"])
                for row in readback
            },
        )

    def test_ecosystem_reads_and_admin_commands_persist_and_audit(self):
        from apps.domain.models import AuditLog, EcosystemRecord

        self._authenticate(self.staff_id)
        self.assertEqual(self.client.get("/api/v1/ecosystems/").status_code, 200)
        forbidden_create = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/ecosystems/",
            {
                "ecosystem_type": "mangrove",
                "area_value": "4.5000",
                "area_unit": "hectares",
                "record_kind": "baseline",
            },
            format="json",
        )
        self.assertEqual(forbidden_create.status_code, 403)

        self._authenticate(self.admin_id)
        created = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/ecosystems/",
            {
                "ecosystem_type": "mangrove",
                "area_value": "4.5000",
                "area_unit": "hectares",
                "record_kind": "baseline",
                "notes": "Declared baseline coverage",
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        record_id = uuid.UUID(created.json()["ecosystem_record_id"])
        self.assertEqual(created.json()["mpa_id"], str(self.mpa_id))
        self.assertEqual(created.json()["area_value"], "4.5000")
        self.assertEqual(created.json()["record_kind"], "baseline")
        self.assertEqual(created.json()["recorded_by_id"], str(self.admin_id))
        self.assertEqual(EcosystemRecord.objects.get(pk=record_id).recorded_by_id, self.admin_id)
        self.assertEqual(
            AuditLog.objects.filter(
                entity_id=record_id,
                action="ecosystem_record_created",
                actor_user_id=self.admin_id,
            ).count(),
            1,
        )

        updated = self.client.patch(
            f"/api/v1/ecosystems/{record_id}/",
            {"notes": "Updated declared coverage"},
            format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(updated.json()["notes"], "Updated declared coverage")
        self.assertEqual(updated.json()["recorded_by_id"], str(self.admin_id))
        self.assertEqual(
            AuditLog.objects.filter(
                entity_id=record_id,
                action="ecosystem_record_updated",
                actor_user_id=self.admin_id,
            ).count(),
            1,
        )

        self._authenticate(self.staff_id)
        self.assertEqual(
            self.client.patch(
                f"/api/v1/ecosystems/{record_id}/",
                {"notes": "Staff update"},
                format="json",
            ).status_code,
            403,
        )
        self._authenticate(self.admin_id)
        changed_owner = self.client.patch(
            f"/api/v1/ecosystems/{record_id}/",
            {"mpa_id": str(self.archived_mpa_id)},
            format="json",
        )
        self.assertEqual(changed_owner.status_code, 400)
        self.assertEqual(EcosystemRecord.objects.get(pk=record_id).mpa_id, self.mpa_id)

        readback = self.client.get("/api/v1/ecosystems/").json()
        self.assertEqual(readback["count"], 1)
        self.assertEqual(readback["results"][0]["ecosystem_record_id"], str(record_id))

    def test_ecosystem_commands_reject_invalid_areas_dates_and_archived_mpas(self):
        from apps.domain.models import EcosystemRecord

        self._authenticate(self.admin_id)
        no_monitoring_date = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/ecosystems/",
            {
                "ecosystem_type": "seagrass",
                "area_value": "6.0000",
                "area_unit": "hectares",
                "record_kind": "monitoring",
            },
            format="json",
        )
        self.assertEqual(no_monitoring_date.status_code, 400)
        self.assertIn("observation_date", str(no_monitoring_date.json()))

        negative_area = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/ecosystems/",
            {
                "ecosystem_type": "seagrass",
                "area_value": "-0.0001",
                "area_unit": "hectares",
                "record_kind": "baseline",
            },
            format="json",
        )
        self.assertEqual(negative_area.status_code, 400)

        archived_mpa = self.client.post(
            f"/api/v1/mpas/{self.archived_mpa_id}/ecosystems/",
            {
                "ecosystem_type": "coral-reef",
                "area_value": "8.2500",
                "area_unit": "hectares",
                "record_kind": "baseline",
            },
            format="json",
        )
        self.assertEqual(archived_mpa.status_code, 409)
        self.assertEqual(EcosystemRecord.objects.count(), 0)
        self.assertEqual(
            self.client.get(f"/api/v1/components/{child_id}/").json()["name"],
            "Renamed Inner Zone",
        )
        alternate_parent = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/components/",
            {
                "name": "Alternate parent",
                "component_type": "reserve",
                "display_order": 7,
            },
            format="json",
        )
        self.assertEqual(alternate_parent.status_code, 201, alternate_parent.content)
        alternate_parent_id = uuid.UUID(alternate_parent.json()["component_id"])
        moved = self.client.patch(
            f"/api/v1/components/{child_id}/",
            {"parent_component_id": str(alternate_parent_id)},
            format="json",
        )
        self.assertEqual(moved.status_code, 200, moved.content)
        self.assertEqual(moved.json()["parent_component_id"], str(alternate_parent_id))
        made_top_level = self.client.patch(
            f"/api/v1/components/{child_id}/",
            {"parent_component_id": None},
            format="json",
        )
        self.assertEqual(made_top_level.status_code, 200, made_top_level.content)
        self.assertIsNone(made_top_level.json()["parent_component_id"])

    def test_component_commands_reject_bad_hierarchy_and_system_fields(self):
        from apps.domain.models import MpaComponentBoundaryVersion, MpaSpatialComponent

        self._authenticate(self.admin_id)
        parent = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/components/",
            {
                "name": "Hierarchy Parent",
                "component_type": "reserve",
                "display_order": 10,
            },
            format="json",
        )
        self.assertEqual(parent.status_code, 201, parent.content)
        parent_id = uuid.UUID(parent.json()["component_id"])
        child = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/components/",
            {
                "name": "Hierarchy Child",
                "component_type": "zone",
                "parent_component_id": str(parent_id),
                "display_order": 11,
            },
            format="json",
        )
        self.assertEqual(child.status_code, 201, child.content)
        child_id = uuid.UUID(child.json()["component_id"])

        for invalid_parent in (
            str(child_id),
            str(uuid.uuid4()),
        ):
            response = self.client.patch(
                f"/api/v1/components/{parent_id}/",
                {"parent_component_id": invalid_parent},
                format="json",
            )
            self.assertEqual(response.status_code, 400, response.content)
        self_parent = self.client.patch(
            f"/api/v1/components/{child_id}/",
            {"parent_component_id": str(child_id)},
            format="json",
        )
        self.assertEqual(self_parent.status_code, 400, self_parent.content)

        other_mpa_id, other_component_id = uuid.uuid4(), uuid.uuid4()
        now = timezone.now()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status, created_at, updated_at) "
                "VALUES (%s, 'Other active MPA', 'marine reserve', 'active', %s, %s)",
                [other_mpa_id, now, now],
            )
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, name, component_type, display_order, status) "
                "VALUES (%s, %s, 'Other MPA parent', 'reserve', 0, 'active')",
                [other_component_id, other_mpa_id],
            )
        cross_mpa = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/components/",
            {
                "name": "Cross-MPA child",
                "component_type": "zone",
                "parent_component_id": str(other_component_id),
                "display_order": 12,
            },
            format="json",
        )
        self.assertEqual(cross_mpa.status_code, 400)
        self.assertIn("parent_mpa_mismatch", str(cross_mpa.json()))

        for field in ("status", "retired_at", "retired_by", "mpa_id", "geometry", "boundary"):
            response = self.client.post(
                f"/api/v1/mpas/{self.mpa_id}/components/",
                {
                    "name": "Blocked component",
                    "component_type": "zone",
                    "display_order": 13,
                    field: "unexpected",
                },
                format="json",
            )
            self.assertEqual(response.status_code, 400, field)
            self.assertIn(field, str(response.json()))

        unsupported_type = self.client.post(
            f"/api/v1/mpas/{self.mpa_id}/components/",
            {"name": "Unknown type", "component_type": "invented", "display_order": 14},
            format="json",
        )
        self.assertEqual(unsupported_type.status_code, 400)
        self.assertIn("component_type_unsupported", str(unsupported_type.json()))
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.filter(
                spatial_component_id__in=(parent_id, child_id)
            ).count(),
            0,
        )

    def test_component_rename_preserves_boundary_versions_and_ordinance_scope(self):
        self._authenticate(self.admin_id)
        original_current = self.client.get(
            f"/api/v1/components/{self.parent_component_id}/current-boundary/"
        ).json()
        original_history = self.client.get(
            f"/api/v1/components/{self.parent_component_id}/boundaries/"
        ).json()
        updated = self.client.patch(
            f"/api/v1/components/{self.parent_component_id}/",
            {"name": "Renamed existing component"},
            format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(
            updated.json()["component_id"],
            str(self.parent_component_id),
        )
        self.assertEqual(
            updated.json()["name"],
            "Renamed existing component",
        )
        current_after = self.client.get(
            f"/api/v1/components/{self.parent_component_id}/current-boundary/"
        ).json()
        history_after = self.client.get(
            f"/api/v1/components/{self.parent_component_id}/boundaries/"
        ).json()
        self.assertEqual(
            current_after["boundary_version_id"],
            original_current["boundary_version_id"],
        )
        self.assertEqual(current_after["geometry"], original_current["geometry"])
        self.assertEqual(
            [row["boundary_version_id"] for row in history_after["results"]],
            [row["boundary_version_id"] for row in original_history["results"]],
        )
        scoped_rules = self.client.get(
            f"/api/v1/ordinances/{self.base_ordinance_id}/rules/"
            f"?spatial_component_id={self.parent_component_id}"
        )
        self.assertEqual(scoped_rules.status_code, 200)
        self.assertIn(
            str(self.parent_rule_id),
            {row["rule_id"] for row in scoped_rules.json()["results"]},
        )

    def test_component_metadata_policy_for_archived_mpas_and_retired_components(self):
        self._authenticate(self.admin_id)
        archived_mpa_create = self.client.post(
            f"/api/v1/mpas/{self.archived_mpa_id}/components/",
            {"name": "Unavailable", "component_type": "zone", "display_order": 0},
            format="json",
        )
        self.assertEqual(archived_mpa_create.status_code, 409)

        retired_update = self.client.patch(
            f"/api/v1/components/{self.child_component_id}/",
            {"name": "Cannot rename retired component"},
            format="json",
        )
        self.assertEqual(retired_update.status_code, 409)

    def test_boundary_history_and_current_use_authoritative_geojson(self):
        self._authenticate(self.admin_id)
        history = self.client.get(
            f"/api/v1/components/{self.parent_component_id}/boundaries/"
        )
        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.json()["count"], 3)
        self.assertNotIn("geometry", history.json()["results"][0])
        self.assertIn("rejected", {row["status"] for row in history.json()["results"]})

        current = self.client.get(
            f"/api/v1/components/{self.parent_component_id}/current-boundary/"
        )
        self.assertEqual(current.status_code, 200)
        boundary = current.json()
        self.assertEqual(
            boundary["boundary_version_id"], str(self.current_version_id)
        )
        self.assertEqual(boundary["geometry"]["type"], "MultiPolygon")
        self.assertEqual(
            boundary["geometry"]["coordinates"][0][0][0], [121.0, 9.0]
        )
        self.assertEqual(boundary["declared_area_ha"], "12.5000")
        self.assertEqual(
            self.client.get(
                f"/api/v1/boundaries/{self.historical_version_id}/"
            ).json()["status"],
            "historical",
        )

    def test_ordinance_projection_relationship_direction_and_rules_scope(self):
        self._authenticate(self.staff_id)
        detail = self.client.get(
            f"/api/v1/ordinances/{self.base_ordinance_id}/"
        )
        self.assertEqual(detail.status_code, 200)
        payload = detail.json()
        self.assertEqual(payload["legal_status"], "amended")
        self.assertEqual(payload["lifecycle_status"], "active")
        self.assertEqual(payload["linked_mpas"][0]["mpa"]["mpa_id"], str(self.mpa_id))
        self.assertEqual(
            self.client.get(
                "/api/v1/ordinances/?legal_status=amended"
            ).json()["count"],
            1,
        )
        self.assertEqual(
            self.client.get(
                f"/api/v1/ordinances/?mpa_id={self.mpa_id}"
            ).json()["count"],
            2,
        )
        self.assertEqual(
            self.client.get("/api/v1/ordinances/?legal_status=unknown").status_code,
            400,
        )
        resolution = payload["legal_resolution"][str(self.mpa_id)]
        self.assertEqual(resolution["state"], "amended")
        self.assertEqual(
            resolution["current_ordinance_id"], str(self.base_ordinance_id)
        )
        self.assertEqual(
            resolution["latest_amendment_context"]["ordinance_id"],
            str(self.amendment_id),
        )

        relationships = self.client.get(
            f"/api/v1/ordinances/{self.base_ordinance_id}/relationships/"
        )
        self.assertEqual(relationships.status_code, 200)
        relationship = relationships.json()["results"][0]
        self.assertEqual(relationship["direction"], "incoming")
        self.assertEqual(relationship["relationship_type"], "amends")
        self.assertEqual(relationship["source_ordinance"]["ordinance_id"], str(self.amendment_id))
        outgoing = self.client.get(
            f"/api/v1/ordinances/{self.amendment_id}/relationships/"
        ).json()["results"][0]
        self.assertEqual(outgoing["direction"], "outgoing")

        all_rules = self.client.get(
            f"/api/v1/ordinances/{self.base_ordinance_id}/rules/"
        ).json()["results"]
        self.assertEqual(len(all_rules), 3)
        parent_rules = self.client.get(
            f"/api/v1/ordinances/{self.base_ordinance_id}/rules/"
            f"?spatial_component_id={self.parent_component_id}"
        ).json()["results"]
        self.assertEqual(
            {rule["rule_id"] for rule in parent_rules},
            {str(self.global_rule_id), str(self.parent_rule_id)},
        )
        self.assertEqual(
            self.client.get(
                "/api/v1/ordinances/"
                f"{self.base_ordinance_id}/rules/?spatial_component_id={uuid.uuid4()}"
            ).status_code,
            404,
        )

    def test_current_boundary_does_not_fall_back_when_none_exists(self):
        self._authenticate(self.staff_id)
        self.assertEqual(
            self.client.get(
                f"/api/v1/components/{self.no_current_component_id}/current-boundary/"
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.get(
                f"/api/v1/components/{uuid.uuid4()}/current-boundary/"
            ).status_code,
            404,
        )

    def test_component_list_and_ordinance_detail_avoid_related_row_query_growth(self):
        self._authenticate(self.staff_id)
        with CaptureQueriesContext(connection) as component_queries:
            component_response = self.client.get(
                f"/api/v1/mpas/{self.mpa_id}/components/"
            )
        self.assertEqual(component_response.status_code, 200)
        self.assertLessEqual(len(component_queries), 5)

        with CaptureQueriesContext(connection) as ordinance_queries:
            ordinance_response = self.client.get(
                f"/api/v1/ordinances/{self.base_ordinance_id}/"
            )
        self.assertEqual(ordinance_response.status_code, 200)
        self.assertLessEqual(len(ordinance_queries), 7)
