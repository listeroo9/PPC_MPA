import json
import os
import unittest
import uuid
from datetime import date

from django.db import connection, transaction
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from apps.api.serializers import ManualMpaEntryCreateSerializer
from apps.domain.models import (
    ApprovalRequest,
    AuditLog,
    EcosystemRecord,
    Mpa,
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Ordinance,
    OrdinanceDate,
    OrdinanceMpa,
    OrdinanceRule,
    Role,
    User,
)
from apps.domain.services.ordinance_commands import create_ordinance


def valid_payload(*, adoption_date="2007-04-16", approval_date="2007-05-21"):
    outer = [
        [118.0, 9.0],
        [118.02, 9.0],
        [118.02, 9.02],
        [118.0, 9.02],
        [118.0, 9.0],
    ]
    inner = [
        [118.005, 9.005],
        [118.01, 9.005],
        [118.01, 9.01],
        [118.005, 9.01],
        [118.005, 9.005],
    ]
    data = {
        "mpa": {
            "name": "Lacson Reef Marine Sanctuary",
            "short_name": "Lacson Reef",
            "mpa_type": "marine sanctuary",
            "sitio": "Tanabag",
            "barangay": "Tanabag",
            "municipality": "Puerto Princesa City",
            "province": "Palawan",
            "declared_area_ha": "500.0000",
        },
        "ordinance": {
            "ordinance_number": "345",
            "title": "Lacson Reef Marine Sanctuary",
            "issuing_body": "Puerto Princesa City Council",
            "source_reference": "Ordinance 345",
        },
        "components": [
            {
                "client_key": "main",
                "name": "Lacson Reef Marine Sanctuary",
                "component_type": "sanctuary",
                "display_order": 0,
                "declared_area_ha": "400.0000",
                "geometry": {"type": "MultiPolygon", "coordinates": [[outer]]},
                "coordinate_source": {
                    "coordinateSourceType": "geographic-decimal",
                    "crsVerification": "unresolved",
                    "verification": "unreviewed",
                    "points": [],
                },
            },
            {
                "client_key": "reef",
                "parent_client_key": "main",
                "name": "Lacson Reef I",
                "component_type": "reef",
                "display_order": 1,
                "declared_area_ha": "50.0000",
                "geometry": {"type": "MultiPolygon", "coordinates": [[inner]]},
            },
        ],
        "ecosystems": [
            {"ecosystem_type": "coral-reef", "area_value": "120.0000", "area_unit": "hectares"}
        ],
        "rules": [
            {
                "rule_type": "permitted",
                "rule_label": "Fishing for subsistence",
                "description": "Permitted under the ordinance conditions.",
                "scope_type": "entire_mpa",
            },
            {
                "rule_type": "penalty",
                "rule_label": "First offense",
                "description": "Fine applies.",
                "scope_type": "entire_mpa",
                "penalty_amount": "0.00",
            },
        ],
    }
    if adoption_date is not None:
        data["adoption_date"] = adoption_date
    if approval_date is not None:
        data["approval_date"] = approval_date
    return data


class ManualMpaEntrySerializerTests(SimpleTestCase):
    def test_optional_dates_and_client_key_hierarchy_are_accepted(self):
        serializer = ManualMpaEntryCreateSerializer(
            data=valid_payload(adoption_date=None, approval_date=None)
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        only_adoption = ManualMpaEntryCreateSerializer(
            data=valid_payload(approval_date=None)
        )
        self.assertTrue(only_adoption.is_valid(), only_adoption.errors)

    def test_ordinance_enacted_and_effectivity_dates_are_optional_dates(self):
        payload = valid_payload()
        payload["ordinance"].update(date_enacted="2007-04-10", effectivity_date=None)
        serializer = ManualMpaEntryCreateSerializer(data=payload)
        self.assertTrue(serializer.is_valid(), serializer.errors)
        self.assertEqual(serializer.validated_data["ordinance"]["date_enacted"], date(2007, 4, 10))
        payload["ordinance"]["effectivity_date"] = "not-a-date"
        invalid = ManualMpaEntryCreateSerializer(data=payload)
        self.assertFalse(invalid.is_valid())
        self.assertIn("effectivity_date", invalid.errors["ordinance"])

    def test_internal_ordinance_uuid_is_rejected(self):
        payload = valid_payload()
        payload["ordinance"]["ordinance_id"] = str(uuid.uuid4())
        serializer = ManualMpaEntryCreateSerializer(data=payload)
        self.assertFalse(serializer.is_valid())
        self.assertIn("ordinance", serializer.errors)

    def test_component_parent_cycles_are_rejected(self):
        payload = valid_payload()
        payload["components"][0]["parent_client_key"] = "reef"
        serializer = ManualMpaEntryCreateSerializer(data=payload)
        self.assertFalse(serializer.is_valid())
        self.assertIn("components", serializer.errors)

    def test_direct_boundary_application_requires_geometry(self):
        payload = valid_payload()
        payload["components"][0]["apply_immediately"] = True
        payload["components"][0]["geometry"] = None
        serializer = ManualMpaEntryCreateSerializer(data=payload)
        self.assertFalse(serializer.is_valid())
        self.assertIn("apply_immediately", serializer.errors["components"][0])


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class ManualMpaEntryIntegrationTests(TestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.user_id = uuid.uuid4()
        role = Role.objects.get(role_code="admin")
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, %s, 'active')",
                [self.user_id, role.role_id, f"{self.user_id}@example.invalid", "Test Admin"],
            )
        self.user = User.objects.get(pk=self.user_id)
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def test_entry_reuses_matching_ordinance_without_duplicating_or_overwriting(self):
        ordinance = create_ordinance(
            actor=self.user,
            metadata={
                "ordinance_number": "REUSE-345",
                "title": "Lacson Reef Marine Sanctuary",
                "issuing_body": "Puerto Princesa City Council",
            },
        )
        OrdinanceDate.objects.create(
            ordinance_date_id=uuid.uuid4(),
            ordinance=ordinance,
            date_role="adoption",
            date_value=date(2007, 4, 16),
            verification_status="verified",
        )
        payload = valid_payload()
        payload["ordinance"].update(ordinance_number="REUSE-345")
        payload.pop("rules", None)
        response = self.client.post(
            "/api/v1/manual-mpa-entries/", payload, format="json"
        )
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["ordinance_id"], ordinance.ordinance_id)
        self.assertEqual(
            Ordinance.objects.filter(ordinance_number="REUSE-345").count(), 1
        )
        self.assertEqual(ordinance.title, "Lacson Reef Marine Sanctuary")
        self.assertEqual(
            list(OrdinanceDate.objects.filter(ordinance=ordinance).values_list(
                "date_role", "date_value"
            )),
            [("adoption", date(2007, 4, 16))],
        )
        self.assertTrue(
            OrdinanceMpa.objects.filter(
                ordinance=ordinance, mpa_id=response.data["mpa_id"], is_primary=True
            ).exists()
        )

    def test_new_ordinance_persists_enacted_and_effectivity_dates(self):
        payload = valid_payload()
        payload["ordinance"].update(
            ordinance_number="DATES-1", date_enacted="2007-04-10", effectivity_date="2007-06-01"
        )
        response = self.client.post("/api/v1/manual-mpa-entries/", payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        ordinance = Ordinance.objects.get(pk=response.data["ordinance_id"])
        self.assertEqual(ordinance.date_enacted, date(2007, 4, 10))
        self.assertEqual(ordinance.effectivity_date, date(2007, 6, 1))
        # adoption and approval stay separate role rows; nothing is copied between the dates
        self.assertEqual(
            set(OrdinanceDate.objects.filter(ordinance=ordinance).values_list("date_role", "date_value")),
            {("adoption", date(2007, 4, 16)), ("approval", date(2007, 5, 21))},
        )
        undated = valid_payload(adoption_date=None, approval_date=None)
        undated["ordinance"].update(ordinance_number="DATES-2", date_enacted=None)
        undated["mpa"]["name"] = "Undated Legal Basis Sanctuary"
        response = self.client.post("/api/v1/manual-mpa-entries/", undated, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        ordinance = Ordinance.objects.get(pk=response.data["ordinance_id"])
        self.assertIsNone(ordinance.date_enacted, "no date is invented")
        self.assertIsNone(ordinance.effectivity_date)

    def test_reused_ordinance_dates_are_never_overwritten_or_filled(self):
        ordinance = create_ordinance(
            actor=self.user,
            metadata={
                "ordinance_number": "REUSE-DATES",
                "title": "Lacson Reef Marine Sanctuary",
                "issuing_body": "Puerto Princesa City Council",
                "date_enacted": date(2007, 4, 10),
            },
        )

        def entry(name, **dates):
            payload = valid_payload()
            payload["mpa"]["name"] = name
            payload["ordinance"].update(ordinance_number="REUSE-DATES", **dates)
            payload.pop("rules", None)
            return payload

        mpas_before = Mpa.objects.count()
        for name, dates in (
            ("Different Enacted Sanctuary", {"date_enacted": "2008-01-01"}),
            ("Filled Effectivity Sanctuary", {"effectivity_date": "2007-06-01"}),
        ):
            # implicit reuse (same number and issuing body) and explicit selection are both refused
            for explicit in (False, True):
                payload = entry(name, **dates)
                if explicit:
                    payload["ordinance"]["existing_ordinance_id"] = str(ordinance.ordinance_id)
                response = self.client.post("/api/v1/manual-mpa-entries/", payload, format="json")
                self.assertEqual(response.status_code, 409, (name, explicit, response.data))
        self.assertEqual(Mpa.objects.count(), mpas_before, "a refused entry creates nothing")
        ordinance.refresh_from_db()
        self.assertEqual(ordinance.date_enacted, date(2007, 4, 10))
        self.assertIsNone(ordinance.effectivity_date, "a missing date is not filled in from an entry")

        # the same stored date, or a blank one, links the existing Ordinance unchanged
        for name, dates in (("Matching Enacted Sanctuary", {"date_enacted": "2007-04-10"}), ("Blank Dates Sanctuary", {"date_enacted": None, "effectivity_date": None})):
            response = self.client.post("/api/v1/manual-mpa-entries/", entry(name, **dates), format="json")
            self.assertEqual(response.status_code, 201, response.data)
            self.assertEqual(response.data["ordinance_id"], ordinance.ordinance_id)
        ordinance.refresh_from_db()
        self.assertEqual((ordinance.date_enacted, ordinance.effectivity_date), (date(2007, 4, 10), None))
        self.assertEqual(Ordinance.objects.filter(ordinance_number="REUSE-DATES").count(), 1)

    def test_admin_can_apply_selected_manual_entry_boundary_without_approval(self):
        payload = valid_payload()
        payload["components"][0]["apply_immediately"] = True
        response = self.client.post(
            "/api/v1/manual-mpa-entries/", payload, format="json"
        )

        self.assertEqual(response.status_code, 201, response.data)
        component_id = response.data["component_ids"]["main"]
        current = MpaComponentBoundaryVersion.objects.get(
            spatial_component_id=component_id,
            status="current",
        )
        child = MpaComponentBoundaryVersion.objects.get(
            spatial_component_id=response.data["component_ids"]["reef"],
        )
        self.assertEqual(current.verification_status, "verified")
        self.assertEqual(current.verified_by_id, self.user_id)
        self.assertEqual(child.status, "draft")
        self.assertFalse(
            ApprovalRequest.objects.filter(
                target_boundary_version_id=current.boundary_version_id
            ).exists()
        )
        audit = AuditLog.objects.get(
            entity_id=current.boundary_version_id,
            action="boundary_applied_by_admin",
        )
        self.assertEqual(audit.actor_user_id, self.user_id)

    def test_different_issuing_body_requires_explicit_distinct_instrument_confirmation(self):
        existing = create_ordinance(
            actor=self.user,
            metadata={
                "ordinance_number": "SAME-NUMBER-1",
                "title": "Other municipality instrument",
                "issuing_body": "Other City Council",
            },
        )
        payload = valid_payload()
        payload["ordinance"].update(
            ordinance_number="SAME-NUMBER-1",
            issuing_body="Puerto Princesa City Council",
        )
        response = self.client.post(
            "/api/v1/manual-mpa-entries/", payload, format="json"
        )
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(
            Ordinance.objects.filter(ordinance_number="SAME-NUMBER-1").count(), 1
        )

        payload["ordinance"]["confirm_distinct_instrument"] = True
        response = self.client.post(
            "/api/v1/manual-mpa-entries/", payload, format="json"
        )
        self.assertEqual(response.status_code, 201, response.data)
        self.assertNotEqual(response.data["ordinance_id"], str(existing.ordinance_id))
        self.assertEqual(
            Ordinance.objects.filter(ordinance_number="SAME-NUMBER-1").count(), 2
        )

        payload["mpa"]["name"] = "Explicitly Linked MPA"
        payload["rules"] = []
        payload["ordinance"]["existing_ordinance_id"] = str(existing.ordinance_id)
        payload["ordinance"]["confirm_distinct_instrument"] = False
        response = self.client.post(
            "/api/v1/manual-mpa-entries/", payload, format="json"
        )
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["ordinance_id"], existing.ordinance_id)

    def test_conflicting_matching_metadata_requires_explicit_existing_selection(self):
        existing = create_ordinance(
            actor=self.user,
            metadata={
                "ordinance_number": "CONFLICT-1",
                "title": "Registered title",
                "issuing_body": "Puerto Princesa City Council",
            },
        )
        OrdinanceDate.objects.create(
            ordinance_date_id=uuid.uuid4(),
            ordinance=existing,
            date_role="adoption",
            date_value=date(2006, 1, 1),
            verification_status="verified",
        )
        payload = valid_payload()
        payload["ordinance"].update(ordinance_number="CONFLICT-1")
        payload.pop("rules", None)
        response = self.client.post(
            "/api/v1/manual-mpa-entries/", payload, format="json"
        )
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(
            Ordinance.objects.filter(ordinance_number="CONFLICT-1").count(), 1
        )

        payload["ordinance"]["existing_ordinance_id"] = str(existing.ordinance_id)
        response = self.client.post(
            "/api/v1/manual-mpa-entries/", payload, format="json"
        )
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["ordinance_id"], existing.ordinance_id)
        existing.refresh_from_db()
        self.assertEqual(existing.title, "Registered title")
        self.assertEqual(
            list(OrdinanceDate.objects.filter(ordinance=existing).values_list(
                "date_role", "date_value"
            )),
            [("adoption", date(2006, 1, 1))],
        )

        payload["mpa"]["name"] = "Distinct MPA Instrument"
        payload["ordinance"].pop("existing_ordinance_id")
        payload["ordinance"]["confirm_distinct_instrument"] = True
        response = self.client.post(
            "/api/v1/manual-mpa-entries/", payload, format="json"
        )
        self.assertEqual(response.status_code, 201, response.data)
        self.assertNotEqual(response.data["ordinance_id"], str(existing.ordinance_id))
        self.assertEqual(
            Ordinance.objects.filter(ordinance_number="CONFLICT-1").count(), 2
        )

    def test_entry_persists_legal_spatial_ecosystem_and_date_roles(self):
        payload = valid_payload()
        payload["ordinance"]["confirm_distinct_instrument"] = True
        response = self.client.post(
            "/api/v1/manual-mpa-entries/",
            payload,
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        mpa = Mpa.objects.get(pk=response.data["mpa_id"])
        ordinance = Ordinance.objects.get(pk=response.data["ordinance_id"])
        self.assertEqual(mpa.short_name, "Lacson Reef")
        self.assertEqual(mpa.municipality, "Puerto Princesa City")
        self.assertEqual(mpa.declared_area_ha, 500)
        self.assertIsNone(ordinance.date_enacted)
        self.assertEqual(
            set(OrdinanceDate.objects.filter(ordinance=ordinance).values_list(
                "date_role", "date_value"
            )),
            {("adoption", date(2007, 4, 16)), ("approval", date(2007, 5, 21))},
        )
        self.assertEqual(ordinance.source_reference, "Ordinance 345")
        ordinance_detail = self.client.get(
            f"/api/v1/ordinances/{ordinance.ordinance_id}/"
        )
        self.assertEqual(ordinance_detail.status_code, 200)
        ordinance_detail.render()
        self.assertEqual(
            json.loads(ordinance_detail.content)["date_roles"],
            [
                {"date_role": "adoption", "date_value": "2007-04-16"},
                {"date_role": "approval", "date_value": "2007-05-21"},
            ],
        )
        link = OrdinanceMpa.objects.get(ordinance=ordinance, mpa=mpa)
        self.assertTrue(link.is_primary)
        components = {
            component.name: component
            for component in MpaSpatialComponent.objects.filter(mpa=mpa)
        }
        self.assertEqual(
            {component.component_type for component in components.values()},
            {"sanctuary", "reef"},
        )
        self.assertEqual(components["Lacson Reef I"].parent_component_id,
                         components["Lacson Reef Marine Sanctuary"].spatial_component_id)
        self.assertTrue(all(
            component.source_ordinance_id == ordinance.ordinance_id
            for component in components.values()
        ))
        main_version = MpaComponentBoundaryVersion.objects.get(
            spatial_component=components["Lacson Reef Marine Sanctuary"]
        )
        self.assertEqual(main_version.status, "draft")
        self.assertIsNone(main_version.verification_status)
        self.assertNotEqual(main_version.status, "current")
        self.assertEqual(main_version.source_ordinance_id, ordinance.ordinance_id)
        self.assertEqual(
            main_version.coordinate_source["coordinateSourceType"],
            "geographic-decimal",
        )
        current_boundary = self.client.get(
            f"/api/v1/components/{components['Lacson Reef Marine Sanctuary'].spatial_component_id}/current-boundary/"
        )
        self.assertEqual(current_boundary.status_code, 404)
        boundary_detail = self.client.get(
            f"/api/v1/boundaries/{main_version.boundary_version_id}/"
        )
        self.assertEqual(boundary_detail.status_code, 200)
        self.assertEqual(
            boundary_detail.data["coordinate_source"]["coordinateSourceType"],
            "geographic-decimal",
        )
        self.assertEqual(
            EcosystemRecord.objects.get(mpa=mpa).ecosystem_type,
            "coral-reef",
        )
        self.assertEqual(OrdinanceRule.objects.filter(ordinance=ordinance).count(), 2)

    def test_optional_dates_and_failed_spatial_write_are_safe(self):
        payload = valid_payload(adoption_date=None, approval_date=None)
        payload["ordinance"]["ordinance_number"] = f"optional-{uuid.uuid4()}"
        response = self.client.post(
            "/api/v1/manual-mpa-entries/",
            payload,
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        ordinance = Ordinance.objects.get(pk=response.data["ordinance_id"])
        self.assertFalse(OrdinanceDate.objects.filter(ordinance=ordinance).exists())

        one_date_payload = valid_payload(approval_date=None)
        one_date_payload["ordinance"]["ordinance_number"] = f"adoption-only-{uuid.uuid4()}"
        # A second MPA with the same name and location is now refused as a duplicate (shared identity rule).
        one_date_payload["mpa"]["name"] = f"Adoption Only MPA {uuid.uuid4()}"
        one_date_response = self.client.post(
            "/api/v1/manual-mpa-entries/",
            one_date_payload,
            format="json",
        )
        self.assertEqual(one_date_response.status_code, 201, one_date_response.data)
        one_date_ordinance = Ordinance.objects.get(
            pk=one_date_response.data["ordinance_id"]
        )
        self.assertEqual(
            list(OrdinanceDate.objects.filter(
                ordinance=one_date_ordinance
            ).values_list("date_role", "date_value")),
            [("adoption", date(2007, 4, 16))],
        )

        before_mpas = Mpa.objects.count()
        before_ordinances = Ordinance.objects.count()
        invalid = valid_payload(adoption_date=None, approval_date=None)
        invalid["mpa"]["name"] = f"Rollback MPA {uuid.uuid4()}"
        invalid["ordinance"]["ordinance_number"] = f"rollback-{uuid.uuid4()}"
        invalid["components"][0]["component_type"] = "unsupported-role"
        failed = self.client.post(
            "/api/v1/manual-mpa-entries/",
            invalid,
            format="json",
        )
        self.assertEqual(failed.status_code, 400, failed.data)
        self.assertEqual(Mpa.objects.count(), before_mpas)
        self.assertEqual(Ordinance.objects.count(), before_ordinances)

    def test_ordinance_325_style_reserve_with_distinct_sanctuary_components(self):
        payload = valid_payload(adoption_date=None, approval_date=None)
        payload["mpa"]["name"] = "Ordinance 325 Reserve"
        payload["ordinance"]["ordinance_number"] = "325"
        payload["ordinance"]["confirm_distinct_instrument"] = True
        first = [
            [118.002, 9.002], [118.004, 9.002], [118.004, 9.004],
            [118.002, 9.004], [118.002, 9.002],
        ]
        second = [
            [118.012, 9.012], [118.014, 9.012], [118.014, 9.014],
            [118.012, 9.014], [118.012, 9.012],
        ]
        payload["components"] = [
            {
                "client_key": "reserve",
                "name": "Main Reserve",
                "component_type": "reserve",
                "display_order": 0,
                "declared_area_ha": "500.0000",
                "geometry": {
                    "type": "MultiPolygon",
                    "coordinates": [[[
                        [118.0, 9.0], [118.02, 9.0], [118.02, 9.02],
                        [118.0, 9.02], [118.0, 9.0],
                    ]]],
                },
            },
            {
                "client_key": "sanctuary-a",
                "parent_client_key": "reserve",
                "name": "Sanctuary A",
                "component_type": "sanctuary",
                "display_order": 1,
                "declared_area_ha": "40.0000",
                "geometry": {"type": "MultiPolygon", "coordinates": [[first]]},
            },
            {
                "client_key": "sanctuary-b",
                "parent_client_key": "reserve",
                "name": "Sanctuary B",
                "component_type": "sanctuary",
                "display_order": 2,
                "declared_area_ha": "60.0000",
                "geometry": {"type": "MultiPolygon", "coordinates": [[second]]},
            },
        ]
        response = self.client.post(
            "/api/v1/manual-mpa-entries/",
            payload,
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        components = list(
            MpaSpatialComponent.objects.filter(mpa_id=response.data["mpa_id"])
            .order_by("display_order")
        )
        self.assertEqual(
            [(component.name, component.component_type) for component in components],
            [
                ("Main Reserve", "reserve"),
                ("Sanctuary A", "sanctuary"),
                ("Sanctuary B", "sanctuary"),
            ],
        )
        areas = {
            version.spatial_component.name: version.declared_area_ha
            for version in MpaComponentBoundaryVersion.objects.filter(
                spatial_component__in=components
            )
        }
        self.assertEqual(areas, {
            "Main Reserve": 500,
            "Sanctuary A": 40,
            "Sanctuary B": 60,
        })


class FishSanctuaryComponentTypeTests(SimpleTestCase):
    def test_fish_sanctuary_is_distinct_and_marine_sanctuary_preserved(self):
        from apps.domain.services.spatial_components import (
            SUPPORTED_COMPONENT_TYPES,
            _validate_component_metadata,
        )

        self.assertIn("fish-sanctuary", SUPPORTED_COMPONENT_TYPES)
        self.assertIn("sanctuary", SUPPORTED_COMPONENT_TYPES)
        for value in ("fish-sanctuary", "sanctuary"):
            result = _validate_component_metadata(
                {"name": "Sabang Reef", "component_type": value, "display_order": 0}
            )
            self.assertTrue(result.valid, (value, result.errors))
        rejected = _validate_component_metadata(
            {"name": "Sabang Reef", "component_type": "fish_sanctuary", "display_order": 0}
        )
        self.assertFalse(rejected.valid)

    def test_serializer_keeps_fish_sanctuary_with_source_only_boundary(self):
        payload = valid_payload()
        payload["components"] = [
            {
                "client_key": "sabang",
                "name": "Sabang Reef",
                "component_type": "fish-sanctuary",
                "display_order": 0,
                "geometry": None,
                "coordinate_source": {
                    "coordinateSourceType": "textual-boundary",
                    "crsVerification": "unresolved",
                    "verification": "unresolved",
                    "points": [],
                },
            }
        ]
        serializer = ManualMpaEntryCreateSerializer(data=payload)
        self.assertTrue(serializer.is_valid(), serializer.errors)
        component = serializer.validated_data["components"][0]
        self.assertEqual(component["component_type"], "fish-sanctuary")
        self.assertIsNone(component.get("geometry"))
