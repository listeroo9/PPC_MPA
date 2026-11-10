import json
import os
import unittest
import uuid
from datetime import date, timedelta
from decimal import Decimal
from urllib.parse import parse_qs, urlparse

from django.core.cache import cache
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    Mpa,
    Ordinance,
    OrdinanceDate,
    OrdinanceDeclaredArea,
    OrdinanceMpa,
    OrdinanceRelationship,
    OrdinanceRule,
    OrdinanceSection,
    ResearchApiAccessLog,
    Role,
    SourceDocument,
    User,
)
from apps.identity.services import issue_login_tokens

from .services import issue_research_client

HMAC_KEY = "research-ordinance-tests-hmac-key"
LIST_URL = "/api/v1/research/ordinances/"

ORDINANCE_KEYS = {
    "id", "ordinance_number", "title", "issuing_body", "summary", "legal_status", "lifecycle_status",
    "retired_at", "date_enacted", "effectivity_date", "dates", "mpas", "declared_areas",
    "rules", "relationships", "source_documents",
}
DATE_KEYS = {"id", "role", "date", "source_document_id", "source_page", "verification_status"}
MPA_KEYS = {"id", "name", "mpa_type", "relationship_scope", "is_primary", "research_mpa_available"}
AREA_KEYS = {
    "id", "area_name", "declared_value", "unit", "area_type", "scope", "component_id", "component_name",
    "source_document_id", "source_page", "verification_status",
}
RULE_KEYS = {
    "id", "rule_type", "label", "description", "scope", "applies_to", "component_id", "component_name",
    "penalty_amount", "penalty_currency", "source_document_id", "source_page", "verification_status",
}
RELATIONSHIP_KEYS = {
    "id", "direction", "relationship_type", "effective_date", "affected_section", "source_page",
    "verification_status", "related",
}
RELATED_KEYS = {"id", "ordinance_number", "title", "legal_status", "lifecycle_status"}
DOCUMENT_KEYS = {"id", "document_type", "page_count", "verification_status"}

# Values written ONLY into internal columns: none may ever appear in a response body.
INTERNAL_MARKERS = [
    "INTERNAL-RETIRE-NOTE", "s3://secret/storage/path.pdf", "deadbeefcafe", "INTERNAL-PROVENANCE",
    "INTERNAL-SOURCE-REFERENCE", "INTERNAL-REL-NOTE", "internal-icon-key", "secret-upload-name.pdf",
    "INTERNAL-RAW-DECLARED", "INTERNAL-LEGACY-ID", "INTERNAL-METADATA", "application/x-internal-mime",
]
FORBIDDEN_KEYS = [
    "storage_key", "checksum", "file_name", "mime_type", "provenance", "created_by", "retired_by",
    "retirement_reason", "icon_key", "raw_declared_value", "source_reference", "legacy_ordinance_id",
    "uploaded_by", "uploaded_at", "metadata", "legal_effect", "archived_at", "is_active", "note",
    "approval", "audit", "notification", "sections", "section_id", "section_label",
]


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class ResearchOrdinanceApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        now = timezone.now()
        self.admin = self._user("admin", "ord-admin")
        self.staff = self._user("staff", "ord-staff")
        self.api = APIClient()
        self.tokens = {}
        for label, scopes in {
            "ordinances": ["ordinances:read"],
            "mpas": ["mpas:read"],
            "spatial": ["spatial:read"],
            "all": ["mpas:read", "spatial:read", "ordinances:read"],
        }.items():
            self.tokens[label] = issue_research_client(
                actor=self.admin,
                name=f"Ordinance test {label}",
                organization="Test University",
                contact_email="ordinance-test@example.invalid",
                purpose="Research ordinance endpoint tests",
                scopes=scopes,
                expires_at=now + timedelta(days=1),
            )

    # ---------- fixtures ----------
    def _user(self, role_code, label):
        now = timezone.now()
        return User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code=role_code),
            email=f"{label}-{uuid.uuid4().hex[:8]}@example.invalid",
            display_name=label,
            password_hash=None,
            status="active",
            must_change_password=False,
            created_at=now,
            updated_at=now,
        )

    def mpa(self, name="Test MPA", **overrides):
        now = timezone.now()
        values = dict(
            mpa_id=uuid.uuid4(), name=name, mpa_type="marine reserve", status="active",
            declared_area_ha="70.0000", created_by=self.admin, archive_reason=None,
            legacy_mpa_id=f"legacy-{uuid.uuid4().hex[:8]}", created_at=now, updated_at=now,
        )
        values.update(overrides)
        return Mpa.objects.create(**values)

    def component(self, mpa, name="Component"):
        component_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, component_type, "
                "parent_component_id, status, display_order, retired_at, verification_status, boundary) "
                "VALUES (%s, %s, %s, 'reserve', NULL, 'active', 0, NULL, 'unreviewed', NULL)",
                [component_id, mpa.mpa_id, name],
            )
        return component_id

    def ordinance(self, number="100", title="An ordinance", **overrides):
        now = timezone.now()
        values = dict(
            ordinance_id=uuid.uuid4(), ordinance_number=number, title=title,
            issuing_body="Sangguniang Panlungsod", legal_status="active", lifecycle_status="active",
            is_active=True, created_by=self.admin, created_at=now, updated_at=now,
            legacy_ordinance_id=f"INTERNAL-LEGACY-ID-{uuid.uuid4().hex[:6]}",
            source_reference="INTERNAL-SOURCE-REFERENCE",
        )
        values.update(overrides)
        return Ordinance.objects.create(**values)

    def link(self, ordinance, mpa, scope="primary", primary=True):
        return OrdinanceMpa.objects.create(
            ordinance=ordinance, mpa=mpa, relationship_scope=scope, is_primary=primary, created_at=timezone.now()
        )

    def document(self, ordinance, **overrides):
        values = dict(
            source_document_id=uuid.uuid4(), ordinance=ordinance, file_name="secret-upload-name.pdf",
            document_type="municipal_ordinance", mime_type="application/x-internal-mime",
            storage_key="s3://secret/storage/path.pdf", page_count=10, checksum="deadbeefcafe",
            uploaded_by=self.admin, uploaded_at=timezone.now(), verification_status="reviewed",
            metadata={"note": "INTERNAL-METADATA"},
        )
        values.update(overrides)
        return SourceDocument.objects.create(**values)

    def rich_ordinance(self, number="325", mpa=None, with_component=True):
        """An ordinance with every nested kind, internal columns filled with markers."""
        now = timezone.now()
        mpa = mpa or self.mpa(f"MPA for {number}")
        ordinance = self.ordinance(number, f"Ordinance {number}", date_enacted=date(2006, 11, 9))
        self.link(ordinance, mpa)
        document = self.document(ordinance)
        component_id = self.component(mpa) if with_component else None
        for role, value, status in [
            ("adopted", date(2006, 10, 23), "verified"),
            ("mayor_approved", date(2006, 11, 9), "verified"),
            ("rejected-role", date(2000, 1, 1), "rejected"),
        ]:
            OrdinanceDate.objects.create(
                ordinance_date_id=uuid.uuid4(), ordinance=ordinance, date_role=role, date_value=value,
                source_document=document, source_page=2, verification_status=status,
                provenance={"x": "INTERNAL-PROVENANCE"},
            )
        section = OrdinanceSection.objects.create(
            section_id=uuid.uuid4(), ordinance=ordinance, source_document=document, section_label="Sec. 1",
            sequence_number=1, title="Title", content="Legal text", category="general", source_page=3,
            source_reference="INTERNAL-SOURCE-REFERENCE", verification_status="verified",
            provenance={"x": "INTERNAL-PROVENANCE"}, created_at=now, updated_at=now,
        )
        OrdinanceSection.objects.create(
            section_id=uuid.uuid4(), ordinance=ordinance, section_label="Sec. 2", sequence_number=2,
            content="Rejected text", verification_status="rejected", created_at=now, updated_at=now,
        )
        OrdinanceRule.objects.create(
            rule_id=uuid.uuid4(), ordinance=ordinance, section=section, rule_type="penalty",
            rule_label="Fine", description="Pay a fine", scope="entire", icon_key="internal-icon-key",
            penalty_amount=Decimal("5000.00"), penalty_currency="PHP", source_document=document,
            source_page=4, verification_status="verified", provenance={"x": "INTERNAL-PROVENANCE"},
            created_at=now, updated_at=now,
        )
        if component_id:
            OrdinanceRule.objects.create(
                rule_id=uuid.uuid4(), ordinance=ordinance, spatial_component_id=component_id,
                rule_type="prohibited", description="No fishing here", verification_status="unreviewed",
                created_at=now, updated_at=now,
            )
        OrdinanceDeclaredArea.objects.create(
            declared_area_id=uuid.uuid4(), ordinance=ordinance, spatial_component_id=component_id,
            source_document=document, area_name="Zone A", declared_value=Decimal("21.1050"),
            unit="hectares", scope="zone", area_type="declared", source_page=1,
            verification_status="verified", provenance={"x": "INTERNAL-PROVENANCE"},
            raw_declared_value="INTERNAL-RAW-DECLARED", source_reference="INTERNAL-SOURCE-REFERENCE",
        )
        return ordinance, mpa

    def relate(self, source, target, kind="amends", effective=None, status="unreviewed"):
        return OrdinanceRelationship.objects.create(
            relationship_id=uuid.uuid4(), source_ordinance=source, target_ordinance=target,
            relationship_type=kind, effective_date=effective, verification_status=status,
            note="INTERNAL-REL-NOTE", source_reference="INTERNAL-SOURCE-REFERENCE",
            created_by=self.admin, created_at=timezone.now(),
        )

    def get(self, path, token="ordinances", **extra):
        headers = {}
        if token is not None:
            plaintext = self.tokens[token].token if token in self.tokens else token
            headers["HTTP_AUTHORIZATION"] = f"Bearer {plaintext}"
        headers.update(extra)
        return self.api.get(path, **headers)

    def detail_url(self, ordinance):
        return f"{LIST_URL}{ordinance.ordinance_id}/"

    # ---------- authentication / scope ----------
    def test_scope_and_authentication(self):
        ordinance = self.ordinance()
        detail = self.detail_url(ordinance)
        for path in (LIST_URL, detail):
            self.assertEqual(self.get(path, "ordinances").status_code, 200)
            self.assertEqual(self.get(path, "all").status_code, 200)
            self.assertEqual(self.get(path, "mpas").status_code, 403)
            self.assertEqual(self.get(path, "spatial").status_code, 403)
            self.assertEqual(self.get(path, None).status_code, 401)
            self.assertEqual(self.get(path, "ppcr_000000000000_" + "x" * 43).status_code, 401)
        # The existing MPA/spatial scopes still do not open ordinances, and vice versa.
        self.assertEqual(self.get("/api/v1/research/mpas/", "ordinances").status_code, 403)
        self.assertEqual(self.get("/api/v1/research/mpas.geojson", "ordinances").status_code, 403)

    def test_revoked_expired_and_invalid_tokens_share_the_generic_failure(self):
        from .services import revoke_research_client

        bodies = set()
        bodies.add(self.get(LIST_URL, None).content)
        bodies.add(self.get(LIST_URL, "ppcr_111111111111_" + "y" * 43).content)
        revoked = self.tokens["ordinances"]
        revoke_research_client(actor=self.admin, client_id=revoked.client.research_client_id, reason="test")
        response = self.get(LIST_URL, "ordinances")
        self.assertEqual(response.status_code, 401)
        bodies.add(response.content)
        expired = self.tokens["all"]
        type(expired.client).objects.filter(pk=expired.client.pk).update(created_at=timezone.now() - timedelta(minutes=5), expires_at=timezone.now() - timedelta(minutes=1))
        response = self.get(LIST_URL, "all")
        self.assertEqual(response.status_code, 401)
        bodies.add(response.content)
        self.assertEqual(len({b for b in bodies if b != self.get(LIST_URL, None).content}), 1)

    def test_admin_and_staff_jwts_cannot_use_research_and_research_tokens_cannot_use_operational(self):
        ordinance = self.ordinance()
        for user in (self.admin, self.staff):
            jwt = issue_login_tokens(user)["access"]
            for path in (LIST_URL, self.detail_url(ordinance)):
                self.assertEqual(self.get(path, jwt).status_code, 401)
        for path in (
            "/api/v1/ordinances/",
            f"/api/v1/ordinances/{ordinance.ordinance_id}/",
            "/api/v1/mpas/",
            "/api/v1/admin/research-api-clients/",
        ):
            self.assertIn(self.get(path, "all").status_code, {401, 403}, path)

    def test_read_only_and_query_credentials_rejected(self):
        for method in ("post", "put", "patch", "delete"):
            response = getattr(self.api, method)(
                LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['ordinances'].token}"
            )
            self.assertEqual(response.status_code, 405, method)
        self.assertEqual(self.get(LIST_URL + "?token=abc").status_code, 400)
        self.assertEqual(self.get(LIST_URL + "?api_key=abc").status_code, 400)

    # ---------- eligibility ----------
    def test_every_legal_status_and_lifecycle_is_visible_as_recorded(self):
        records = {}
        for status in ("active", "amended", "replaced", "repealed"):
            records[status] = self.ordinance(f"N-{status}", legal_status=status)
        retired = self.ordinance(
            "N-retired", lifecycle_status="retired", retired_at=timezone.now(),
            retirement_reason="INTERNAL-RETIRE-NOTE", retired_by=self.admin,
        )
        body = self.get(LIST_URL).json()
        by_number = {row["ordinance_number"]: row for row in body["results"]}
        for status in records:
            self.assertEqual(by_number[f"N-{status}"]["legal_status"], status)
            self.assertEqual(by_number[f"N-{status}"]["lifecycle_status"], "active")
        self.assertEqual(by_number["N-retired"]["lifecycle_status"], "retired")
        self.assertEqual(by_number["N-retired"]["legal_status"], "active")
        self.assertIsNotNone(by_number["N-retired"]["retired_at"])
        text = json.dumps(body)
        self.assertNotIn("INTERNAL-RETIRE-NOTE", text)
        self.assertEqual(self.get(self.detail_url(retired)).status_code, 200)

    def test_deleted_and_unknown_ordinances_are_indistinguishable_404s(self):
        gone = self.ordinance("gone", deleted_at=timezone.now())
        shown = self.ordinance("shown")
        listing = self.get(LIST_URL).json()
        self.assertEqual([r["ordinance_number"] for r in listing["results"]], ["shown"])
        self.assertEqual(listing["count"], 1)
        first = self.get(self.detail_url(gone))
        second = self.get(f"{LIST_URL}{uuid.uuid4()}/")
        self.assertEqual((first.status_code, second.status_code), (404, 404))
        self.assertEqual(first.content, second.content)
        self.assertEqual(self.get(self.detail_url(shown)).status_code, 200)

    def test_linked_mpas_follow_the_historical_link_not_research_mpa_eligibility(self):
        ordinance = self.ordinance("links")
        available = self.mpa("Available MPA")
        archived = self.mpa("Archived MPA", status="archived", archived_at=timezone.now(), archive_reason="closed")
        pending = self.mpa("Pending MPA", status="pending")
        deleted = self.mpa("Deleted MPA", deleted_at=timezone.now())
        for index, mpa in enumerate((available, archived, pending, deleted)):
            self.link(ordinance, mpa, primary=index == 0)
        mpas = {m["name"]: m for m in self.get(self.detail_url(ordinance)).json()["mpas"]}
        self.assertEqual(set(mpas), {"Available MPA", "Archived MPA", "Pending MPA"})
        self.assertIs(mpas["Available MPA"]["research_mpa_available"], True)
        self.assertIs(mpas["Archived MPA"]["research_mpa_available"], False)
        self.assertIs(mpas["Pending MPA"]["research_mpa_available"], False)
        for entry in mpas.values():
            self.assertEqual(set(entry), MPA_KEYS)
        # The MPA dataset itself is unchanged: archived/pending MPAs are still not served there.
        names = [m["name"] for m in self.get("/api/v1/research/mpas/", "all").json()["results"]]
        self.assertEqual(names, ["Available MPA"])
        unlinked = self.ordinance("unlinked")
        self.assertEqual(self.get(self.detail_url(unlinked)).json()["mpas"], [])

    # ---------- safe-field contract ----------
    def test_exact_key_sets_and_no_internal_data(self):
        ordinance, _mpa = self.rich_ordinance()
        other, _ = self.rich_ordinance("326")
        self.relate(ordinance, other, "amends", date(2007, 1, 1))
        listing = self.get(LIST_URL)
        detail = self.get(self.detail_url(ordinance))
        row = next(r for r in listing.json()["results"] if r["ordinance_number"] == "325")
        self.assertEqual(set(row), ORDINANCE_KEYS)
        self.assertEqual(row, detail.json(), "list item and detail share one shape")
        for key, expected in (
            ("dates", DATE_KEYS), ("mpas", MPA_KEYS), ("declared_areas", AREA_KEYS),
            ("rules", RULE_KEYS), ("relationships", RELATIONSHIP_KEYS),
            ("source_documents", DOCUMENT_KEYS),
        ):
            self.assertTrue(row[key], key)
            for item in row[key]:
                self.assertEqual(set(item), expected, key)
        self.assertEqual(set(row["relationships"][0]["related"]), RELATED_KEYS)
        # Sections are not part of the researcher contract, even though the backend still holds them.
        self.assertNotIn("sections", row)
        self.assertTrue(all("section_id" not in rule for rule in row["rules"]))
        for response in (listing, detail):
            text = response.content.decode()
            for marker in INTERNAL_MARKERS:
                self.assertNotIn(marker, text, marker)
            for legacy in ("Legal text", "Rejected text", "Sec. 1", "Sec. 2"):
                self.assertNotIn(legacy, text, f"section text {legacy!r} must not leak")
            for key in FORBIDDEN_KEYS:
                self.assertNotIn(f'"{key}"', text, key)
            self.assertNotIn(self.tokens["ordinances"].token, text)
            self.assertNotIn("Bearer", text)
        self.assertIsInstance(row["declared_areas"][0]["declared_value"], float)
        penalty = next(r for r in row["rules"] if r["rule_type"] == "penalty")
        self.assertIsInstance(penalty["penalty_amount"], float)
        self.assertEqual(penalty["penalty_amount"], 5000.0)

    # ---------- nested legal data and distinctions ----------
    def test_dates_roles_and_recorded_dates_stay_distinct(self):
        ordinance, _ = self.rich_ordinance()
        row = self.get(self.detail_url(ordinance)).json()
        self.assertEqual(row["date_enacted"], "2006-11-09")
        self.assertIsNone(row["effectivity_date"])
        self.assertEqual(
            [(d["role"], d["date"], d["verification_status"]) for d in row["dates"]],
            [("adopted", "2006-10-23", "verified"), ("mayor_approved", "2006-11-09", "verified")],
        )  # roles exactly as stored; the 'rejected' date row is omitted

    def test_rules_declared_areas_and_source_documents_without_sections(self):
        ordinance, mpa = self.rich_ordinance()
        sections_before = list(OrdinanceSection.objects.order_by("section_id").values_list("section_id", "section_label", "content", "verification_status"))
        self.assertEqual(len(sections_before), 2, "the backend still holds both section rows")
        row = self.get(self.detail_url(ordinance)).json()
        self.assertNotIn("sections", row)
        self.assertTrue(all("section_id" not in rule for rule in row["rules"]), "no orphan section uuid on rules")
        # Traceability stays through the source document and page.
        penalty = next(r for r in row["rules"] if r["rule_type"] == "penalty")
        self.assertEqual(penalty["source_page"], 4)
        self.assertIsNotNone(penalty["source_document_id"])
        applies = {r["rule_type"]: r["applies_to"] for r in row["rules"]}
        self.assertEqual(applies, {"penalty": "entire_mpa", "prohibited": "component"})
        component_rule = next(r for r in row["rules"] if r["applies_to"] == "component")
        self.assertIsNotNone(component_rule["component_id"], "component of an available MPA is resolvable")
        self.assertEqual(component_rule["component_name"], "Component", "the component name is exposed with its id")
        self.assertIsNone(penalty["component_id"])
        self.assertIsNone(penalty["component_name"])
        area = row["declared_areas"][0]
        self.assertEqual((area["declared_value"], area["unit"]), (21.105, "hectares"))
        self.assertEqual((area["component_id"] is not None, area["component_name"]), (True, "Component"))
        # Declared legal area is independent of the MPA-level declared area and any GIS value.
        self.assertEqual(float(Mpa.objects.get(pk=mpa.mpa_id).declared_area_ha), 70.0)
        self.assertNotIn("declared_area_ha", json.dumps(row))
        self.assertEqual(len(row["source_documents"]), 1)
        self.assertEqual(row["source_documents"][0]["page_count"], 10)
        # Reading the API changed nothing in the section data.
        self.assertEqual(sections_before, list(OrdinanceSection.objects.order_by("section_id").values_list("section_id", "section_label", "content", "verification_status")))

    def test_a_document_cited_only_by_a_hidden_section_is_still_listed(self):
        ordinance = self.ordinance("777", "Section-only citation", date_enacted=date(2010, 1, 1))
        document = self.document(ordinance)
        now = timezone.now()
        OrdinanceSection.objects.create(
            section_id=uuid.uuid4(), ordinance=ordinance, source_document=document, section_label="Sec. 1",
            sequence_number=1, content="Only a section cites this document", verification_status="verified",
            created_at=now, updated_at=now,
        )
        row = self.get(self.detail_url(ordinance)).json()
        self.assertEqual([d["id"] for d in row["source_documents"]], [str(document.source_document_id)])
        self.assertNotIn("Only a section cites", json.dumps(row), "the section text itself stays hidden")
        self.assertNotIn("sections", row)
        self.assertEqual(OrdinanceSection.objects.filter(ordinance=ordinance).count(), 1)

    def test_an_owned_document_cited_nowhere_is_listed(self):
        ordinance = self.ordinance("778", "Uncited document", date_enacted=date(2010, 1, 1))
        document = self.document(ordinance)
        self.assertEqual(OrdinanceSection.objects.filter(ordinance=ordinance).count(), 0)
        row = self.get(self.detail_url(ordinance)).json()
        self.assertEqual([d["id"] for d in row["source_documents"]], [str(document.source_document_id)])
        for nested in ("dates", "declared_areas", "rules", "relationships"):
            self.assertEqual(row[nested], [], nested)
        listing = next(r for r in self.get(LIST_URL).json()["results"] if r["ordinance_number"] == "778")
        self.assertEqual(listing, row, "list and detail agree")

    def test_a_document_of_another_ordinance_is_never_included(self):
        mine = self.ordinance("779", "Mine", date_enacted=date(2010, 1, 1))
        other = self.ordinance("780", "Someone else", date_enacted=date(2011, 1, 1))
        my_doc = self.document(mine, document_type="municipal_ordinance")
        other_doc = self.document(other, document_type="amendment")
        # Even a citation pointing at the other ordinance's document does not pull it in.
        OrdinanceDate.objects.create(
            ordinance_date_id=uuid.uuid4(), ordinance=mine, date_role="adopted", date_value=date(2010, 1, 1),
            source_document=other_doc, source_page=1, verification_status="verified",
        )
        row = self.get(self.detail_url(mine)).json()
        self.assertEqual([d["id"] for d in row["source_documents"]], [str(my_doc.source_document_id)])
        other_row = self.get(self.detail_url(other)).json()
        self.assertEqual([d["id"] for d in other_row["source_documents"]], [str(other_doc.source_document_id)])

    def test_every_owned_document_is_listed_with_exactly_the_safe_fields(self):
        ordinance = self.ordinance("781", "Two documents", date_enacted=date(2010, 1, 1))
        first = self.document(ordinance, document_type="municipal_ordinance", page_count=10)
        second = self.document(ordinance, document_type="annex", page_count=None, verification_status="unreviewed")
        none_ordinance = self.ordinance("782", "No documents", date_enacted=date(2012, 1, 1))
        row = self.get(self.detail_url(ordinance)).json()
        self.assertEqual({d["id"] for d in row["source_documents"]}, {str(first.source_document_id), str(second.source_document_id)})
        for document in row["source_documents"]:
            self.assertEqual(set(document), DOCUMENT_KEYS)
        self.assertEqual(self.get(self.detail_url(none_ordinance)).json()["source_documents"], [])
        text = json.dumps(row)
        for marker in ("secret-upload-name.pdf", "s3://secret/storage/path.pdf", "deadbeefcafe", "application/x-internal-mime", "INTERNAL-METADATA"):
            self.assertNotIn(marker, text, marker)
        for key in ("file_name", "storage_key", "checksum", "mime_type", "uploaded_by", "uploaded_at", "metadata"):
            self.assertNotIn(f'"{key}"', text, key)

    def test_component_ids_of_unavailable_mpas_are_not_exposed(self):
        ordinance, mpa = self.rich_ordinance()
        Mpa.objects.filter(pk=mpa.mpa_id).update(status="pending")
        row = self.get(self.detail_url(ordinance)).json()
        component_rule = next(r for r in row["rules"] if r["applies_to"] == "component")
        self.assertIsNone(component_rule["component_id"])
        self.assertIsNone(component_rule["component_name"])
        self.assertIsNone(row["declared_areas"][0]["component_id"])
        self.assertIsNone(row["declared_areas"][0]["component_name"])
        self.assertFalse(row["mpas"][0]["research_mpa_available"])

    def test_relationships_are_recorded_evidence_not_legal_conclusions(self):
        old = self.ordinance("OLD", title="Old law")
        new = self.ordinance("NEW", title="New law")
        self.relate(new, old, "repeals", effective=None, status="unreviewed")
        self.relate(new, old, "amends", effective=date(2030, 1, 1), status="verified")  # future-dated
        rejected = self.ordinance("REJ")
        self.relate(rejected, old, "references", status="rejected")
        old_row = self.get(self.detail_url(old)).json()
        new_row = self.get(self.detail_url(new)).json()
        # Recorded status is returned exactly as stored, whatever relationships exist.
        self.assertEqual((old_row["legal_status"], old_row["lifecycle_status"]), ("active", "active"))
        self.assertNotIn("legal_effect", json.dumps(old_row))
        incoming = {r["relationship_type"]: r for r in old_row["relationships"]}
        self.assertEqual(set(incoming), {"repeals", "amends"})  # rejected relationship omitted
        for entry in incoming.values():
            self.assertEqual(entry["direction"], "incoming")
            self.assertEqual(entry["related"]["ordinance_number"], "NEW")
        self.assertIsNone(incoming["repeals"]["effective_date"], "null stays null; no fallback date")
        self.assertEqual(incoming["amends"]["effective_date"], "2030-01-01")
        self.assertEqual(incoming["amends"]["verification_status"], "verified")
        self.assertTrue(all(r["direction"] == "outgoing" for r in new_row["relationships"]))
        self.assertEqual({r["related"]["ordinance_number"] for r in new_row["relationships"]}, {"OLD"})

    # ---------- pagination ----------
    def test_pagination_is_deterministic_with_sanitized_links(self):
        for index in range(5):
            self.ordinance("same-number", title=f"Dup {index}")
        for index in range(3):
            self.ordinance(f"N-{index}")
        first = self.get(LIST_URL + "?page_size=3&utm_source=x&session=abc").json()
        self.assertEqual(first["count"], 8)
        self.assertEqual(len(first["results"]), 3)
        self.assertIsNone(first["previous"])
        parsed = urlparse(first["next"])
        self.assertEqual(parsed.path, LIST_URL)
        self.assertEqual(parse_qs(parsed.query), {"page": ["2"], "page_size": ["3"]})
        seen = [r["id"] for r in first["results"]]
        page = 2
        while True:
            body = self.get(f"{LIST_URL}?page={page}&page_size=3").json()
            seen.extend(r["id"] for r in body["results"])
            self.assertNotIn("ppcr_", json.dumps({"next": body["next"], "previous": body["previous"]}))
            if not body["next"]:
                break
            page += 1
        self.assertEqual(len(seen), 8)
        self.assertEqual(len(set(seen)), 8)
        again = [r["id"] for r in self.get(LIST_URL + "?page_size=100").json()["results"]]
        self.assertEqual(again, seen, "stable order incl. the id tie-breaker")
        self.assertEqual(self.get(LIST_URL + "?page=99").status_code, 404)
        self.assertEqual(self.get(LIST_URL + "?page_size=abc").status_code, 400)
        self.assertEqual(self.get(LIST_URL + "?page_size=0").status_code, 400)
        self.assertEqual(len(self.get(LIST_URL + "?page_size=1000").json()["results"]), 8)

    # ---------- headers and logging ----------
    def test_cache_headers_on_success_and_errors(self):
        ordinance = self.ordinance()
        checks = [
            (self.get(LIST_URL), 200), (self.get(self.detail_url(ordinance)), 200),
            (self.get(LIST_URL, "mpas"), 403), (self.get(f"{LIST_URL}{uuid.uuid4()}/"), 404),
            (self.get(LIST_URL, None), 401), (self.api.head(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['ordinances'].token}"), 200),
        ]
        for response, status in checks:
            self.assertEqual(response.status_code, status)
            self.assertEqual(response["Cache-Control"], "private, no-store")
            self.assertIn("Authorization", response["Vary"])

    def test_access_log_records_scope_counts_and_no_secrets(self):
        ordinance = self.ordinance("a")
        self.ordinance("b")
        self.get(LIST_URL + "?page_size=1&utm_source=x")
        self.get(self.detail_url(ordinance))
        self.get(LIST_URL, "mpas")
        self.get(f"{LIST_URL}{uuid.uuid4()}/")
        logs = {(row.path, row.status_code): row for row in ResearchApiAccessLog.objects.all()}
        listing = logs[(LIST_URL, 200)]
        self.assertEqual((listing.scope, listing.result_count), ("ordinances:read", 1))
        self.assertEqual(logs[(f"{LIST_URL}{ordinance.ordinance_id}/", 200)].result_count, 1)
        self.assertEqual(logs[(LIST_URL, 403)].scope, "ordinances:read")
        missing = next(row for (path, status), row in logs.items() if status == 404)
        self.assertIsNone(missing.result_count)
        for row in logs.values():
            self.assertNotIn("?", row.path)
            self.assertNotIn(self.tokens["ordinances"].token, json.dumps([row.path, row.user_agent]))

    # ---------- performance ----------
    def test_query_count_does_not_grow_with_number_of_ordinances(self):
        mpa = self.mpa("Shared MPA")
        first, _ = self.rich_ordinance("1", mpa=mpa)
        second, _ = self.rich_ordinance("2", mpa=mpa)
        self.relate(first, second, "references")
        for path in (LIST_URL, self.detail_url(first)):
            self.assertEqual(self.get(path).status_code, 200)  # warm-up: first-use credential write

        def count(path):
            with CaptureQueriesContext(connection) as queries:
                self.assertEqual(self.get(path).status_code, 200)
            return len(queries)

        small = count(LIST_URL)
        for index in range(3, 9):
            extra, _ = self.rich_ordinance(str(index), mpa=mpa)
            self.relate(extra, first, "amends")
        self.assertEqual(count(LIST_URL), small)
        self.assertEqual(count(self.detail_url(first)), count(self.detail_url(second)))

    # ---------- the other research datasets are unchanged ----------
    def test_mpa_endpoints_still_work_and_do_not_leak_ordinance_data(self):
        self.rich_ordinance()
        body = self.get("/api/v1/research/mpas/", "all")
        self.assertEqual(body.status_code, 200)
        text = body.content.decode()
        for needle in ("ordinance", "Legal text", "INTERNAL"):
            self.assertNotIn(needle, text)
