import os
import unittest
import uuid
from datetime import date, timedelta

from django.core.cache import cache
from django.db import DatabaseError, IntegrityError, connection, transaction
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.api.serializers import ManualMpaEcosystemSerializer
from apps.domain.models import (
    AuditLog,
    EcosystemRecord,
    Mpa,
    Ordinance,
    Role,
    SourceDocument,
    User,
)
from apps.identity.services import issue_login_tokens
from apps.research.services import issue_research_client

VERIFY = "/api/v1/ecosystems/{}/verify/"
UNVERIFY = "/api/v1/ecosystems/{}/unverify/"
DETAIL = "/api/v1/ecosystems/{}/"


class ManualEntryEcosystemUnitDefaultTests(SimpleTestCase):
    """Approved correction: new Manual MPA Entry ecosystem rows default to the canonical `hectares`."""

    def test_omitted_unit_defaults_to_hectares_and_explicit_units_are_untouched(self):
        omitted = ManualMpaEcosystemSerializer(data={"ecosystem_type": "mangrove", "area_value": "4.5"})
        self.assertTrue(omitted.is_valid(), omitted.errors)
        self.assertEqual(omitted.validated_data["area_unit"], "hectares")
        explicit = ManualMpaEcosystemSerializer(data={"ecosystem_type": "mangrove", "area_value": "4.5", "area_unit": "ha"})
        self.assertTrue(explicit.is_valid(), explicit.errors)
        self.assertEqual(explicit.validated_data["area_unit"], "ha", "an explicit unit is never rewritten or converted")


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY="ecosystem-verification-tests-hmac-key")
class EcosystemVerificationTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.admin = self._user("admin")
        self.staff = self._user("staff")
        self.mpa = self.make_mpa("Verification MPA")
        self.api = APIClient()
        self.login(self.admin)

    # ---------- fixtures ----------
    def _user(self, role_code):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code=role_code),
            email=f"{role_code}-{uuid.uuid4().hex[:8]}@example.invalid", display_name=role_code,
            password_hash=None, status="active", must_change_password=False, created_at=now, updated_at=now,
        )

    def login(self, user):
        self.api = APIClient()
        self.api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")

    def make_mpa(self, name, **overrides):
        now = timezone.now()
        values = dict(
            mpa_id=uuid.uuid4(), name=name, mpa_type="marine reserve", status="active", created_by=self.admin,
            archive_reason=None, legacy_mpa_id=f"legacy-{uuid.uuid4().hex[:8]}", created_at=now, updated_at=now,
        )
        values.update(overrides)
        return Mpa.objects.create(**values)

    def make_record(self, mpa=None, **overrides):
        now = timezone.now()
        values = dict(
            ecosystem_record_id=uuid.uuid4(), mpa=mpa or self.mpa, ecosystem_type="mangrove", area_value="12.5000",
            area_unit="hectares", record_kind="baseline", observation_date=None, status=None,
            source_reference="Field survey 2026", recorded_by=self.admin, notes="internal note",
            created_at=now, updated_at=now,
        )
        values.update(overrides)
        return EcosystemRecord.objects.create(**values)

    def make_document(self):
        now = timezone.now()
        ordinance = Ordinance.objects.create(
            ordinance_id=uuid.uuid4(), ordinance_number="EV-1", title="Evidence", issuing_body="Council",
            legal_status="active", lifecycle_status="active", is_active=True, created_by=self.admin,
            created_at=now, updated_at=now,
        )
        return SourceDocument.objects.create(
            source_document_id=uuid.uuid4(), ordinance=ordinance, file_name="evidence.pdf",
            storage_key="evidence/evidence.pdf", uploaded_by=self.admin, uploaded_at=now, verification_status="reviewed",
        )

    def issues(self, response):
        return {issue["code"] for issue in response.json().get("issues", [])}

    def verify(self, record):
        return self.api.post(VERIFY.format(record.ecosystem_record_id), {}, format="json")

    def force_verified_sql(self, record_id):
        return EcosystemRecord.objects.filter(pk=record_id).update(verification_status="verified", verified_at=timezone.now())

    # ---------- DB constraints / trigger ----------
    def test_new_rows_default_to_unreviewed_and_legacy_style_rows_stay_unconstrained(self):
        record = self.make_record(area_unit="ha", status="SIMULATED", source_reference=None)
        record.refresh_from_db()
        self.assertEqual((record.verification_status, record.verified_at, record.verified_by_id), ("unreviewed", None, None))

    def test_db_check_enforces_every_release_requirement(self):
        cases = {
            "no kind": dict(record_kind=None),
            "no area": dict(area_value=None),
            "unit ha": dict(area_unit="ha"),
            "no provenance (NULL)": dict(source_reference=None),
            "blank reference": dict(source_reference=""),
            "whitespace reference": dict(source_reference="   "),
            "simulated": dict(status="SIMULATED"),
            "simulated mixed case + spaces": dict(status=" Simulated "),
        }
        for label, overrides in cases.items():
            record = self.make_record(**overrides)
            with self.assertRaises(IntegrityError, msg=label), transaction.atomic():
                self.force_verified_sql(record.ecosystem_record_id)
        record = self.make_record()
        with self.assertRaises(IntegrityError), transaction.atomic():  # verified without verified_at
            EcosystemRecord.objects.filter(pk=record.pk).update(verification_status="verified")
        with self.assertRaises(IntegrityError), transaction.atomic():  # only unreviewed|verified exist for ecosystems
            EcosystemRecord.objects.filter(pk=record.pk).update(verification_status="rejected")

    def test_provenance_can_be_a_document_or_a_trimmed_reference(self):
        document_only = self.make_record(ecosystem_type="seagrass", source_reference=None, source_document=self.make_document())
        trimmed_reference = self.make_record(ecosystem_type="coral-reef", source_reference="  Survey 2026  ", area_unit=" Hectares ")
        for record in (document_only, trimmed_reference):
            self.assertEqual(self.force_verified_sql(record.ecosystem_record_id), 1)

    def test_one_verified_baseline_per_mpa_and_type_but_monitoring_has_no_uniqueness(self):
        first = self.make_record()
        second = self.make_record()
        self.assertEqual(EcosystemRecord.objects.filter(mpa=self.mpa, ecosystem_type="mangrove").count(), 2, "unreviewed duplicates stay allowed")
        self.force_verified_sql(first.ecosystem_record_id)
        with self.assertRaises(IntegrityError), transaction.atomic():
            self.force_verified_sql(second.ecosystem_record_id)
        other_type = self.make_record(ecosystem_type="seagrass")
        self.assertEqual(self.force_verified_sql(other_type.ecosystem_record_id), 1)
        other_mpa = self.make_record(mpa=self.make_mpa("Another MPA"))
        self.assertEqual(self.force_verified_sql(other_mpa.ecosystem_record_id), 1)
        observed = date(2026, 3, 3)
        a = self.make_record(record_kind="monitoring", observation_date=observed, source_reference="Survey A")
        b = self.make_record(record_kind="monitoring", observation_date=observed, source_reference="Survey B")
        for record in (a, b):
            self.assertEqual(self.force_verified_sql(record.ecosystem_record_id), 1)
        self.assertEqual(
            EcosystemRecord.objects.filter(mpa=self.mpa, record_kind="monitoring", observation_date=observed, verification_status="verified").count(), 2,
            "several independently sourced verified observations on the same date coexist",
        )

    def test_a_verified_row_is_db_immutable_until_returned_to_unreviewed(self):
        record = self.make_record()
        self.force_verified_sql(record.ecosystem_record_id)
        for change in (dict(area_value="99"), dict(notes="changed"), dict(area_unit="acres"), dict(status="x"), dict(source_reference="other")):
            with self.assertRaises(DatabaseError, msg=str(change)), transaction.atomic():
                EcosystemRecord.objects.filter(pk=record.pk).update(**change)
        EcosystemRecord.objects.filter(pk=record.pk).update(verification_status="unreviewed", verified_at=None, verified_by=None)
        self.assertEqual(EcosystemRecord.objects.filter(pk=record.pk).update(area_value="12"), 1)

    # ---------- service / API ----------
    def test_admin_verifies_a_valid_record_with_audit_and_read_fields(self):
        record = self.make_record()
        response = self.verify(record)
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertEqual(body["verification_status"], "verified")
        self.assertEqual(body["verified_by_id"], str(self.admin.user_id))
        self.assertIsNotNone(body["verified_at"])
        stored = EcosystemRecord.objects.get(pk=record.pk)
        self.assertEqual((stored.verification_status, stored.verified_by_id), ("verified", self.admin.user_id))
        self.assertEqual(AuditLog.objects.filter(entity_id=record.ecosystem_record_id, action="ecosystem_record_verified", actor_user=self.admin).count(), 1)
        self.login(self.staff)
        detail = self.api.get(DETAIL.format(record.ecosystem_record_id)).json()
        self.assertEqual((detail["verification_status"], detail["verified_by_id"]), ("verified", str(self.admin.user_id)))
        self.assertIn("verification_status", self.api.get("/api/v1/ecosystems/").json()["results"][0])

    def test_permissions_and_missing_records(self):
        record = self.make_record()
        self.login(self.staff)
        self.assertEqual(self.verify(record).status_code, 403)
        self.assertEqual(self.api.post(UNVERIFY.format(record.ecosystem_record_id), {}, format="json").status_code, 403)
        anonymous = APIClient()
        self.assertEqual(anonymous.post(VERIFY.format(record.ecosystem_record_id), {}, format="json").status_code, 401)
        self.login(self.admin)
        self.assertEqual(self.api.post(VERIFY.format(uuid.uuid4()), {}, format="json").status_code, 404)
        deleted = self.make_record(mpa=self.make_mpa("Deleted MPA", deleted_at=timezone.now()))
        self.assertEqual(self.verify(deleted).status_code, 404)
        self.assertEqual(EcosystemRecord.objects.get(pk=record.pk).verification_status, "unreviewed")

    def test_each_failed_requirement_returns_its_friendly_code_and_changes_nothing(self):
        cases = {
            "ecosystem_source_required": [dict(source_reference=None), dict(source_reference="   ")],
            "ecosystem_simulated_not_verifiable": [dict(status="SIMULATED"), dict(status="simulated")],
            "ecosystem_unit_must_be_hectares": [dict(area_unit="ha")],
            "ecosystem_area_required": [dict(area_value=None)],
            "ecosystem_record_kind_required": [dict(record_kind=None)],
        }
        for code, variants in cases.items():
            for overrides in variants:
                record = self.make_record(**overrides)
                response = self.verify(record)
                self.assertEqual(response.status_code, 400, (code, overrides))
                self.assertIn(code, self.issues(response), (code, overrides))
                self.assertEqual(EcosystemRecord.objects.get(pk=record.pk).verification_status, "unreviewed")

    def test_the_simulated_dev_rows_stay_unreviewed_and_unverifiable(self):
        demo = self.make_record(
            ecosystem_type="coral-reef", area_value="96.2000", record_kind="monitoring", observation_date=date(2026, 11, 3),
            status="SIMULATED", source_reference="DEMO-ECOSYSTEM-2026-03",
            notes="SIMULATED / DEMONSTRATION DATA; illustrative development data only",
        )
        response = self.verify(demo)
        self.assertEqual(response.status_code, 400)
        self.assertIn("ecosystem_simulated_not_verifiable", self.issues(response))
        self.assertEqual(EcosystemRecord.objects.get(pk=demo.pk).verification_status, "unreviewed")

    def test_provenance_via_document_alone_verifies(self):
        record = self.make_record(source_reference=None, source_document=self.make_document())
        self.assertEqual(self.verify(record).status_code, 200)

    def test_verified_records_cannot_be_edited_until_returned_to_unreviewed(self):
        record = self.make_record()
        self.assertEqual(self.verify(record).status_code, 200)
        self.assertEqual(self.verify(record).status_code, 409, "already verified")
        edit = self.api.patch(DETAIL.format(record.ecosystem_record_id), {"notes": "changed"}, format="json")
        self.assertEqual(edit.status_code, 409)
        self.assertEqual(EcosystemRecord.objects.get(pk=record.pk).notes, "internal note")
        back = self.api.post(UNVERIFY.format(record.ecosystem_record_id), {}, format="json")
        self.assertEqual(back.status_code, 200, back.content)
        self.assertEqual((back.json()["verification_status"], back.json()["verified_at"], back.json()["verified_by_id"]), ("unreviewed", None, None))
        self.assertEqual(AuditLog.objects.filter(entity_id=record.ecosystem_record_id, action="ecosystem_record_unverified").count(), 1)
        self.assertEqual(self.api.post(UNVERIFY.format(record.ecosystem_record_id), {}, format="json").status_code, 409, "not verified")
        edited = self.api.patch(DETAIL.format(record.ecosystem_record_id), {"notes": "changed"}, format="json")
        self.assertEqual(edited.status_code, 200)
        self.assertEqual(self.verify(record).status_code, 200, "re-verification works")

    def test_duplicate_verified_baseline_conflicts_but_verified_monitoring_may_coexist(self):
        first, second = self.make_record(), self.make_record()
        self.assertEqual(self.verify(first).status_code, 200)
        duplicate = self.verify(second)
        self.assertEqual(duplicate.status_code, 400)
        self.assertIn("ecosystem_verified_duplicate", self.issues(duplicate))
        observed = date(2026, 5, 5)
        a = self.make_record(record_kind="monitoring", observation_date=observed, source_reference="A")
        b = self.make_record(record_kind="monitoring", observation_date=observed, source_reference="B")
        self.assertEqual((self.verify(a).status_code, self.verify(b).status_code), (200, 200))

    def test_archived_mpa_records_cannot_be_verified(self):
        archived = self.make_mpa("Archived MPA", status="archived", archived_at=timezone.now(), archive_reason="closed")
        record = self.make_record(mpa=archived)
        self.assertEqual(self.verify(record).status_code, 409)

    def test_verification_fields_are_not_writable_through_create_or_patch(self):
        for field, value in (("verification_status", "verified"), ("verified_at", "2026-01-01T00:00:00Z"), ("verified_by", str(self.admin.user_id))):
            created = self.api.post(
                f"/api/v1/mpas/{self.mpa.mpa_id}/ecosystems/",
                {"ecosystem_type": "mangrove", "area_value": "1", "area_unit": "hectares", "record_kind": "baseline", field: value},
                format="json",
            )
            self.assertEqual(created.status_code, 400, field)
        record = self.make_record()
        for field, value in (("verification_status", "verified"), ("verified_at", "2026-01-01T00:00:00Z")):
            self.assertEqual(self.api.patch(DETAIL.format(record.ecosystem_record_id), {field: value}, format="json").status_code, 400, field)
        created = self.api.post(
            f"/api/v1/mpas/{self.mpa.mpa_id}/ecosystems/",
            {"ecosystem_type": "seagrass", "area_value": "1", "area_unit": "hectares", "record_kind": "baseline", "source_reference": "x"},
            format="json",
        )
        self.assertEqual((created.status_code, created.json()["verification_status"]), (201, "unreviewed"), "new rows are never verified")
        self.assertEqual(self.api.post(VERIFY.format(record.ecosystem_record_id), {"x": 1}, format="json").status_code, 400, "verify takes no body")

    def test_legacy_ha_rows_need_an_intentional_edit_before_they_can_be_verified(self):
        legacy = self.make_record(area_unit="ha")
        self.assertIn("ecosystem_unit_must_be_hectares", self.issues(self.verify(legacy)))
        self.assertEqual(EcosystemRecord.objects.get(pk=legacy.pk).area_unit, "ha", "no automatic rewrite or conversion")
        self.assertEqual(self.api.patch(DETAIL.format(legacy.ecosystem_record_id), {"area_unit": "hectares"}, format="json").status_code, 200)
        self.assertEqual(self.verify(legacy).status_code, 200)

    def test_research_ecosystem_endpoint_serves_only_verified_records(self):
        """Superseded 7A absence check: since Phase 7B the Research API serves ONLY verified records."""
        client = issue_research_client(
            actor=self.admin, name="Ecosystem scope check", organization="Test", contact_email="e@example.invalid",
            purpose="7B check", scopes=["ecosystems:read"], expires_at=timezone.now() + timedelta(days=1),
        )
        unreviewed = self.make_record()
        empty = APIClient().get("/api/v1/research/ecosystems/", HTTP_AUTHORIZATION=f"Bearer {client.token}")
        self.assertEqual((empty.status_code, empty.json()["count"]), (200, 0), "an unreviewed record is never served")
        self.assertEqual(self.verify(unreviewed).status_code, 200)
        served = APIClient().get("/api/v1/research/ecosystems/", HTTP_AUTHORIZATION=f"Bearer {client.token}").json()
        self.assertEqual([row["id"] for row in served["results"]], [str(unreviewed.ecosystem_record_id)])
