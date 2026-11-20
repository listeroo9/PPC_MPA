"""Phase 2C-C: two-dimensional (dataset x target) enforcement of the Research API.

Fixture world: MPAs A, B, C (each eligible for every MPA dataset: verified boundary,
verified ecosystem record, reviewed + complete MEAT assessment, approved incident)
and ordinances X, Y, Z (linked to A, B, C). Credentials are issued on grants whose
items are either `all` or explicit `selected` targets.

Runs only with RUN_DATABASE_TESTS=true on the isolated `test_` database.
"""

import uuid
from datetime import date, datetime, timedelta
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

from django.contrib.gis.geos import GEOSGeometry, Point
from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.test import APIClient

from apps.domain.models import (
    EcosystemRecord,
    EffectivenessAssessment,
    FieldIncident,
    MeatAssessmentResponse,
    MeatItem,
    Mpa,
    MpaComponentBoundaryVersion,
    Ordinance,
    OrdinanceMpa,
    ResearchAccessGrant,
    ResearchAccessGrantItem,
    ResearchAccessGrantItemTarget,
    ResearchApiAccessLog,
    ResearchApiClient,
)
from apps.identity.services import issue_login_tokens

from . import data_urls
from .access_scope import TARGET_KINDS, target_kind_for_scope
from .access_views import ResearchAccessSummaryView
from .permissions import HasResearchScope, IsResearchClient
from .scopes import ALLOWED_RESEARCH_SCOPES
from .services import _create_client, authenticate_research_token, revoke_research_client, rotate_research_client
from .test_access_requests import DATABASE_TESTS, make_user
from .views import ResearchAPIView

HMAC_KEY = "research-target-enforcement-tests-hmac-key"
BASE = "/api/v1/research/"
WKT = "MULTIPOLYGON(((119 10,119 11,120 11,120 10,119 10)))"
MANILA = ZoneInfo("Asia/Manila")

LIST_URLS = {
    "mpas:read": BASE + "mpas/",
    "spatial:read": BASE + "mpas.geojson",
    "ordinances:read": BASE + "ordinances/",
    "ecosystems:read": BASE + "ecosystems/",
    "effectiveness:read": BASE + "effectiveness-assessments/",
    "incident-stats:read": BASE + "incident-statistics/",
}


@DATABASE_TESTS
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class TargetFixtures(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        self.admin = make_user("admin", f"tgt-admin-{uuid.uuid4().hex[:6]}")
        self.staff = make_user("staff", f"tgt-staff-{uuid.uuid4().hex[:6]}")
        self.api = APIClient()
        self.items = list(MeatItem.objects.order_by("sequence_number"))
        self.mpas = {name: self.make_mpa(name) for name in ("A", "B", "C")}
        self.ordinances = {}
        for name, mpa_name in (("X", "A"), ("Y", "B"), ("Z", "C")):
            ordinance = self.make_ordinance(name)
            OrdinanceMpa.objects.create(
                ordinance=ordinance, mpa=self.mpas[mpa_name], relationship_scope="primary", is_primary=True,
                created_at=timezone.now(),
            )
            self.ordinances[name] = ordinance

    # ------------------------------------------------------------ fixtures
    def make_mpa(self, name):
        now = timezone.now()
        mpa = Mpa.objects.create(
            mpa_id=uuid.uuid4(), name=f"MPA {name}", mpa_type="marine reserve", status="active",
            date_established=date(2010, 1, 1), declared_area_ha="70.0000", created_by=self.admin,
            legacy_mpa_id=f"legacy-{uuid.uuid4().hex[:8]}", created_at=now, updated_at=now,
        )
        component_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, component_type, "
                "parent_component_id, status, display_order, verification_status) "
                "VALUES (%s, %s, %s, 'reserve', NULL, 'active', 0, 'unreviewed')",
                [component_id, mpa.mpa_id, f"Zone {name}"],
            )
        MpaComponentBoundaryVersion.objects.create(
            boundary_version_id=uuid.uuid4(), spatial_component_id=component_id, geometry=GEOSGeometry(WKT, srid=4326),
            status="current", verification_status="verified", verified_by=self.admin, verified_at=now,
            source_checked=True, created_by=self.admin, created_at=now, updated_at=now,
        )
        record = EcosystemRecord.objects.create(
            ecosystem_record_id=uuid.uuid4(), mpa=mpa, ecosystem_type="mangrove", area_value="12.5000",
            area_unit="hectares", record_kind="baseline", source_reference="Baseline survey 2024", recorded_by=self.staff,
            created_at=now, updated_at=now,
        )
        EcosystemRecord.objects.filter(pk=record.pk).update(verification_status="verified", verified_at=now, verified_by=self.admin)
        assessment = EffectivenessAssessment.objects.create(
            assessment_id=uuid.uuid4(), mpa=mpa, assessment_date=date(2024, 6, 1), submitted_by=self.staff,
            status="reviewed", reviewed_by=self.admin, reviewed_at=now, created_at=now, updated_at=now,
        )
        MeatAssessmentResponse.objects.bulk_create(
            [
                MeatAssessmentResponse(
                    response_id=uuid.uuid4(), assessment=assessment, meat_item=item, actual_points=item.max_points,
                    created_at=now, updated_at=now,
                )
                for item in self.items
            ]
        )
        FieldIncident.objects.create(
            incident_id=uuid.uuid4(), mpa=mpa, reported_by=self.staff, violation_type="Illegal fishing",
            severity="Medium", priority="HIGH", status="Open", location=Point(119.5, 10.5, srid=4326),
            occurred_at=now - timedelta(days=1), report_source="patrol_report", location_certainty="exact",
            review_status="approved", reviewed_by=self.admin, reviewed_at=now,
            reported_at=datetime(2026, 6, 15, 10, 0, tzinfo=MANILA), created_at=now, updated_at=now,
        )
        mpa.assessment_id = assessment.assessment_id
        mpa.ecosystem_record_id = record.ecosystem_record_id
        return mpa

    def make_ordinance(self, name):
        now = timezone.now()
        return Ordinance.objects.create(
            ordinance_id=uuid.uuid4(), ordinance_number=f"ORD-{name}", title=f"Ordinance {name}",
            issuing_body="Council", legal_status="active", lifecycle_status="active", is_active=True,
            created_by=self.admin, created_at=now, updated_at=now,
        )

    def issue(self, spec, *, client_scopes=None, expires_at=None):
        """spec: {scope: 'all' | [target objects]} -> IssuedResearchCredential on a direct grant."""
        now = timezone.now()
        grant = ResearchAccessGrant.objects.create(
            grant_id=uuid.uuid4(), created_by=self.admin, created_at=now, researcher_confirmation="not_required"
        )
        for scope, targets in spec.items():
            kind = target_kind_for_scope(scope)
            item = ResearchAccessGrantItem.objects.create(
                grant_item_id=uuid.uuid4(), grant=grant, scope=scope, target_kind=kind,
                target_mode="all" if targets == "all" else "selected", created_at=now,
            )
            if targets != "all":
                for target in targets:
                    ResearchAccessGrantItemTarget.objects.create(
                        grant_item_target_id=uuid.uuid4(), grant_item=item, target_kind=kind, origin="admin_issued",
                        mpa=target if kind == "mpa" else None, ordinance=target if kind == "ordinance" else None,
                        created_at=now,
                    )
        return _create_client(
            admin=self.admin,
            text={"name": "Lab", "organization": "Uni", "contact_email": "lab@example.invalid", "purpose": "study"},
            scopes=sorted(client_scopes or spec), expires_at=expires_at, now=now, grant=grant,
        )

    def get(self, path, credential, **extra):
        token = credential if isinstance(credential, str) else credential.token
        return self.api.get(path, HTTP_AUTHORIZATION=f"Bearer {token}", **extra)

    # ------------------------------------------------------------ response helpers
    def mpa_ids_in(self, scope, response):
        body = response.json()
        if scope == "spatial:read":
            return {feature["properties"]["mpa_id"] for feature in body["features"]}
        rows = body["results"]
        if scope == "mpas:read":
            return {row["id"] for row in rows}
        if scope == "incident-stats:read":
            return {row["mpa"]["id"] for row in rows}
        return {row["mpa"]["id"] for row in rows}

    def ids(self, *names):
        return {str(self.mpas[name].mpa_id) for name in names}

    def detail_url(self, scope, name):
        mpa = self.mpas[name]
        return {
            "mpas:read": f"{BASE}mpas/{mpa.mpa_id}/",
            "spatial:read": f"{BASE}mpas/{mpa.mpa_id}/boundary/",
            "ecosystems:read": f"{BASE}ecosystems/{mpa.ecosystem_record_id}/",
            "effectiveness:read": f"{BASE}effectiveness-assessments/{mpa.assessment_id}/",
        }[scope]


MPA_DATASETS = ("mpas:read", "spatial:read", "ecosystems:read", "effectiveness:read", "incident-stats:read")
DETAIL_DATASETS = ("mpas:read", "spatial:read", "ecosystems:read", "effectiveness:read")


class SixDatasetEnforcementTests(TargetFixtures):
    def test_single_target_for_every_dataset(self):
        for scope in MPA_DATASETS:
            with self.subTest(scope=scope):
                credential = self.issue({scope: [self.mpas["A"]]})
                response = self.get(LIST_URLS[scope], credential)
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(self.mpa_ids_in(scope, response), self.ids("A"))
                if scope in DETAIL_DATASETS:
                    self.assertEqual(self.get(self.detail_url(scope, "A"), credential).status_code, 200)
                    self.assertEqual(self.get(self.detail_url(scope, "B"), credential).status_code, 404)
        credential = self.issue({"ordinances:read": [self.ordinances["X"]]})
        rows = self.get(LIST_URLS["ordinances:read"], credential).json()["results"]
        self.assertEqual([row["id"] for row in rows], [str(self.ordinances["X"].ordinance_id)])
        self.assertEqual(self.get(f"{BASE}ordinances/{self.ordinances['X'].ordinance_id}/", credential).status_code, 200)
        self.assertEqual(self.get(f"{BASE}ordinances/{self.ordinances['Y'].ordinance_id}/", credential).status_code, 404)

    def test_multiple_targets_for_every_dataset(self):
        for scope in MPA_DATASETS:
            with self.subTest(scope=scope):
                credential = self.issue({scope: [self.mpas["A"], self.mpas["B"]]})
                self.assertEqual(self.mpa_ids_in(scope, self.get(LIST_URLS[scope], credential)), self.ids("A", "B"))
                if scope in DETAIL_DATASETS:
                    self.assertEqual(self.get(self.detail_url(scope, "C"), credential).status_code, 404)
        credential = self.issue({"ordinances:read": [self.ordinances["X"], self.ordinances["Z"]]})
        rows = self.get(LIST_URLS["ordinances:read"], credential).json()["results"]
        self.assertEqual({row["id"] for row in rows}, {str(self.ordinances[n].ordinance_id) for n in "XZ"})

    def test_all_targets_follow_live_eligibility(self):
        credential = self.issue({scope: "all" for scope in LIST_URLS})
        for scope in MPA_DATASETS:
            self.assertEqual(self.mpa_ids_in(scope, self.get(LIST_URLS[scope], credential)), self.ids("A", "B", "C"))
        # A record that becomes eligible during the grant is included (live eligibility)...
        self.mpas["D"] = self.make_mpa("D")
        self.assertEqual(self.mpa_ids_in("mpas:read", self.get(LIST_URLS["mpas:read"], credential)), self.ids("A", "B", "C", "D"))
        # ...and one that stops being eligible disappears, for selected grants too.
        Mpa.objects.filter(pk=self.mpas["B"].pk).update(status="archived", archived_at=timezone.now(), archived_by=self.admin, archive_reason="Merged")
        self.assertEqual(self.mpa_ids_in("mpas:read", self.get(LIST_URLS["mpas:read"], credential)), self.ids("A", "C", "D"))
        selected = self.issue({"mpas:read": [self.mpas["B"]]})
        self.assertEqual(self.get(self.detail_url("mpas:read", "B"), selected).status_code, 404)
        self.assertEqual(self.get(LIST_URLS["mpas:read"], selected).json()["count"], 0)

    def test_each_dataset_keeps_its_own_targets(self):
        credential = self.issue({
            "mpas:read": [self.mpas["A"], self.mpas["B"], self.mpas["C"]],
            "ecosystems:read": [self.mpas["A"], self.mpas["B"]],
            "ordinances:read": [self.ordinances["X"], self.ordinances["Y"]],
        })
        self.assertEqual(self.mpa_ids_in("mpas:read", self.get(LIST_URLS["mpas:read"], credential)), self.ids("A", "B", "C"))
        self.assertEqual(self.mpa_ids_in("ecosystems:read", self.get(LIST_URLS["ecosystems:read"], credential)), self.ids("A", "B"))
        self.assertEqual(self.get(self.detail_url("mpas:read", "C"), credential).status_code, 200)
        self.assertEqual(self.get(self.detail_url("ecosystems:read", "C"), credential).status_code, 404)
        self.assertEqual(self.get(f"{BASE}ordinances/{self.ordinances['Z'].ordinance_id}/", credential).status_code, 404)
        for scope in ("spatial:read", "effectiveness:read", "incident-stats:read"):
            self.assertEqual(self.get(LIST_URLS[scope], credential).status_code, 403, scope)

    def test_out_of_grant_detail_is_indistinguishable_from_missing(self):
        credential = self.issue({scope: [self.mpas["A"]] for scope in DETAIL_DATASETS})
        for scope in DETAIL_DATASETS:
            with self.subTest(scope=scope):
                denied = self.get(self.detail_url(scope, "B"), credential)
                missing_url = self.detail_url(scope, "B").replace(
                    str(self.mpas["B"].mpa_id) if scope in ("mpas:read", "spatial:read")
                    else str(self.mpas["B"].ecosystem_record_id if scope == "ecosystems:read" else self.mpas["B"].assessment_id),
                    str(uuid.uuid4()),
                )
                missing = self.get(missing_url, credential)
                self.assertEqual((denied.status_code, denied.json()), (missing.status_code, missing.json()))
                self.assertEqual(denied.status_code, 404)


class FilterAndPaginationTests(TargetFixtures):
    def test_filters_only_narrow_the_grant(self):
        credential = self.issue({"ecosystems:read": [self.mpas["A"], self.mpas["B"]]})
        url = LIST_URLS["ecosystems:read"]
        self.assertEqual(self.mpa_ids_in("ecosystems:read", self.get(f"{url}?mpa={self.mpas['A'].mpa_id}", credential)), self.ids("A"))
        outside = self.get(f"{url}?mpa={self.mpas['C'].mpa_id}", credential)
        unknown = self.get(f"{url}?mpa={uuid.uuid4()}", credential)
        self.assertEqual((outside.status_code, outside.json()), (unknown.status_code, unknown.json()))
        self.assertEqual(outside.json()["count"], 0)

    def test_malformed_wrong_and_repeated_filters_are_rejected(self):
        credential = self.issue({"mpas:read": "all", "ordinances:read": "all"})
        self.assertEqual(self.get(f"{LIST_URLS['mpas:read']}?mpa=not-a-uuid", credential).status_code, 400)
        self.assertEqual(self.get(f"{LIST_URLS['mpas:read']}?ordinance={uuid.uuid4()}", credential).status_code, 400)
        self.assertEqual(self.get(f"{LIST_URLS['ordinances:read']}?mpa={uuid.uuid4()}", credential).status_code, 400)
        repeated = f"{LIST_URLS['mpas:read']}?mpa={self.mpas['A'].mpa_id}&mpa={self.mpas['B'].mpa_id}"
        self.assertEqual(self.get(repeated, credential).status_code, 400)
        ordinance = self.ordinances["Y"]
        rows = self.get(f"{LIST_URLS['ordinances:read']}?ordinance={ordinance.ordinance_id}", credential).json()["results"]
        self.assertEqual([row["id"] for row in rows], [str(ordinance.ordinance_id)])

    def test_pagination_links_keep_only_page_size_and_the_validated_filter(self):
        credential = self.issue({"mpas:read": "all", "spatial:read": [self.mpas["A"], self.mpas["B"]]})
        body = self.get(f"{LIST_URLS['mpas:read']}?page_size=1&mpa={self.mpas['A'].mpa_id}&junk=1", credential).json()
        self.assertEqual(body["count"], 1)
        self.assertIsNone(body["next"])
        body = self.get(f"{LIST_URLS['mpas:read']}?page_size=1&junk=1", credential).json()
        self.assertEqual(parse_qs(urlparse(body["next"]).query), {"page": ["2"], "page_size": ["1"]})
        # GeoJSON collection paginated by MPA over the SPATIAL targets only.
        first = self.get(f"{LIST_URLS['spatial:read']}?page_size=1", credential).json()
        self.assertEqual(first["numberMatched"], 2)
        second = self.get(first["next"], credential).json()
        self.assertEqual(
            {f["properties"]["mpa_id"] for f in first["features"] + second["features"]}, self.ids("A", "B")
        )
        self.assertIsNone(second["next"])
        filtered = self.get(f"{LIST_URLS['spatial:read']}?page_size=1&mpa={self.mpas['B'].mpa_id}&junk=1", credential).json()
        self.assertEqual((filtered["numberMatched"], filtered["numberReturned"]), (1, 1))
        self.assertEqual(self.get(f"{LIST_URLS['mpas:read']}?page=2&page_size=1&mpa={self.mpas['A'].mpa_id}", credential).status_code, 404)

    def test_filter_link_is_carried_and_logged(self):
        for name in ("D", "E"):
            self.mpas[name] = self.make_mpa(name)
        credential = self.issue({"ecosystems:read": "all"})
        url = f"{LIST_URLS['ecosystems:read']}?page_size=1&mpa={self.mpas['A'].mpa_id}"
        self.get(url, credential)
        log = ResearchApiAccessLog.objects.filter(research_client_id=credential.client.pk).latest("requested_at")
        self.assertEqual(log.target_filter_id, self.mpas["A"].mpa_id)
        self.assertEqual(log.grant_item_id, credential.client.grant.items.get(scope="ecosystems:read").pk)
        self.assertNotIn("?", log.path)


class SpatialSecurityTests(TargetFixtures):
    def test_spatial_targets_are_independent_of_metadata_targets(self):
        credential = self.issue({"mpas:read": "all", "spatial:read": [self.mpas["A"]]})
        self.assertEqual(self.get(self.detail_url("mpas:read", "C"), credential).status_code, 200)
        for suffix in ("boundary/", "boundary.geojson"):
            self.assertEqual(self.get(f"{BASE}mpas/{self.mpas['C'].mpa_id}/{suffix}", credential).status_code, 404, suffix)
            self.assertEqual(self.get(f"{BASE}mpas/{self.mpas['A'].mpa_id}/{suffix}", credential).status_code, 200, suffix)
        metadata_only = self.issue({"mpas:read": "all"})
        self.assertEqual(self.get(f"{BASE}mpas/{self.mpas['A'].mpa_id}/boundary/", metadata_only).status_code, 403)

    def test_geojson_features_and_counts_never_include_out_of_grant_mpas(self):
        everything = self.issue({"spatial:read": "all"})
        total = self.get(LIST_URLS["spatial:read"], everything).json()["numberMatched"]
        self.assertEqual(total, 3)
        credential = self.issue({"spatial:read": [self.mpas["A"]]})
        body = self.get(LIST_URLS["spatial:read"], credential).json()
        self.assertEqual((body["numberMatched"], body["numberReturned"]), (1, 1))
        self.assertEqual({f["properties"]["mpa_id"] for f in body["features"]}, self.ids("A"))
        self.assertNotIn(str(self.mpas["B"].mpa_id), str(body))
        outside = self.get(f"{LIST_URLS['spatial:read']}?mpa={self.mpas['C'].mpa_id}", credential).json()
        self.assertEqual((outside["numberMatched"], outside["features"]), (0, []))
        with_accept = self.get(f"{BASE}mpas/{self.mpas['B'].mpa_id}/boundary.geojson", credential, HTTP_ACCEPT="application/json")
        self.assertEqual(with_accept.status_code, 404)


class NestedReferenceTests(TargetFixtures):
    def test_ordinance_grant_shows_mpa_labels_but_never_mpa_data(self):
        credential = self.issue({"ordinances:read": [self.ordinances["X"]]})
        record = self.get(f"{BASE}ordinances/{self.ordinances['X'].ordinance_id}/", credential).json()
        self.assertEqual([entry["id"] for entry in record["mpas"]], [str(self.mpas["A"].mpa_id)])
        self.assertEqual(set(record["mpas"][0]), {"id", "name", "mpa_type", "relationship_scope", "is_primary", "research_mpa_available"})
        for path in (f"{BASE}mpas/{self.mpas['A'].mpa_id}/", f"{BASE}mpas/{self.mpas['A'].mpa_id}/boundary/", LIST_URLS["ecosystems:read"]):
            self.assertEqual(self.get(path, credential).status_code, 403, path)

    def test_incident_statistics_are_restricted_before_aggregation(self):
        everything = self.issue({"incident-stats:read": "all"})
        all_rows = {row["mpa"]["id"]: row for row in self.get(LIST_URLS["incident-stats:read"], everything).json()["results"]}
        credential = self.issue({"incident-stats:read": [self.mpas["B"]]})
        rows = self.get(LIST_URLS["incident-stats:read"], credential).json()["results"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0], all_rows[str(self.mpas["B"].mpa_id)])  # identical totals / suppression
        with CaptureQueriesContext(connection) as queries:
            self.get(LIST_URLS["incident-stats:read"], credential)
        grouped = [q["sql"] for q in queries.captured_queries if "GROUP BY" in q["sql"] and "field_incidents" in q["sql"]]
        self.assertTrue(grouped)
        self.assertTrue(all("HAVING" not in sql for sql in grouped))


class CredentialLifecycleTests(TargetFixtures):
    def test_expired_and_revoked_credentials_are_401(self):
        expired = self.issue({"mpas:read": "all"}, expires_at=timezone.now() + timedelta(seconds=1))
        ResearchApiClient.objects.filter(pk=expired.client.pk).update(
            created_at=timezone.now() - timedelta(days=2), expires_at=timezone.now() - timedelta(days=1)
        )
        self.assertEqual(self.get(LIST_URLS["mpas:read"], expired).status_code, 401)
        revoked = self.issue({"mpas:read": "all"})
        revoke_research_client(actor=self.admin, client_id=revoked.client.pk, reason="Done")
        self.assertEqual(self.get(LIST_URLS["mpas:read"], revoked).status_code, 401)

    def test_revoked_grant_and_grant_item_take_effect_immediately(self):
        credential = self.issue({"mpas:read": "all", "ecosystems:read": "all"})
        self.assertEqual(self.get(LIST_URLS["ecosystems:read"], credential).status_code, 200)
        ResearchAccessGrantItem.objects.filter(grant=credential.client.grant, scope="ecosystems:read").update(
            revoked_at=timezone.now(), revoked_by=self.admin, revocation_reason="Withdrawn"
        )
        self.assertEqual(self.get(LIST_URLS["ecosystems:read"], credential).status_code, 403)
        self.assertEqual(self.get(LIST_URLS["mpas:read"], credential).status_code, 200)
        ResearchAccessGrant.objects.filter(pk=credential.client.grant_id).update(
            revoked_at=timezone.now(), revoked_by=self.admin, revocation_reason="Ended"
        )
        self.assertEqual(self.get(LIST_URLS["mpas:read"], credential).status_code, 401)

    def test_pending_or_declined_confirmation_is_never_usable(self):
        # The database already forbids a credential on a pending/declined grant; this
        # proves authentication ALSO refuses it (defence in depth), bypassing the guard
        # trigger only inside this rolled-back test.
        credential = self.issue({"mpas:read": "all"})
        with connection.cursor() as cursor:
            cursor.execute("ALTER TABLE research_access_grants DISABLE TRIGGER trg_research_grant_guard")
            cursor.execute("ALTER TABLE research_access_grants DROP CONSTRAINT ck_research_access_grants_direct_no_confirmation")
            for state, revoked in (("pending", False), ("declined", True)):
                cursor.execute(
                    "UPDATE research_access_grants SET researcher_confirmation = %s, "
                    "researcher_responded_at = CASE WHEN %s = 'declined' THEN now() END, "
                    "revoked_at = CASE WHEN %s THEN now() END, revocation_reason = CASE WHEN %s THEN 'Declined' END "
                    "WHERE grant_id = %s",
                    [state, state, revoked, revoked, credential.client.grant_id],
                )
                self.assertEqual(self.get(LIST_URLS["mpas:read"], credential).status_code, 401, state)

    def test_effective_scopes_are_the_intersection_of_credential_and_grant(self):
        credential = self.issue({"mpas:read": "all", "spatial:read": "all"}, client_scopes=["mpas:read"])
        self.assertEqual(self.get(LIST_URLS["mpas:read"], credential).status_code, 200)
        self.assertEqual(self.get(LIST_URLS["spatial:read"], credential).status_code, 403)
        principal = authenticate_research_token(credential.token)
        self.assertEqual(principal.scopes, frozenset({"mpas:read"}))
        self.assertIsNone(principal.target_scope("spatial:read"))

    def test_rotation_keeps_exactly_the_same_targets(self):
        credential = self.issue({"ecosystems:read": [self.mpas["A"]]})
        rotated = rotate_research_client(actor=self.admin, client_id=credential.client.pk)
        self.assertEqual(self.get(LIST_URLS["ecosystems:read"], credential).status_code, 401)
        self.assertEqual(self.mpa_ids_in("ecosystems:read", self.get(LIST_URLS["ecosystems:read"], rotated)), self.ids("A"))

    def test_read_only_methods_and_dashboard_tokens(self):
        credential = self.issue({"mpas:read": "all"})
        headers = {"HTTP_AUTHORIZATION": f"Bearer {credential.token}"}
        for path in (LIST_URLS["mpas:read"], BASE + "access/"):
            for method in ("post", "put", "patch", "delete"):
                self.assertEqual(getattr(self.api, method)(path, {}, format="json", **headers).status_code, 405, (path, method))
        jwt = issue_login_tokens(self.admin)["access"]
        self.assertEqual(self.api.get(BASE + "access/", HTTP_AUTHORIZATION=f"Bearer {jwt}").status_code, 401)
        self.assertEqual(self.api.get(BASE + "access/").status_code, 401)


class AccessSummaryTests(TargetFixtures):
    def test_summary_describes_only_the_callers_own_grant(self):
        credential = self.issue({
            "mpas:read": [self.mpas["A"], self.mpas["B"]],
            "ecosystems:read": [self.mpas["B"]],
            "ordinances:read": [self.ordinances["X"]],
            "spatial:read": "all",
        })
        Mpa.objects.filter(pk=self.mpas["B"].pk).update(status="archived", archived_at=timezone.now(), archived_by=self.admin, archive_reason="Merged")
        response = self.get(BASE + "access/", credential)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        body = response.json()
        self.assertEqual(set(body), {"credential", "datasets", "limits"})
        self.assertEqual(set(body["credential"]), {"name", "organization", "token_prefix", "expires_at"})
        datasets = {entry["scope"]: entry for entry in body["datasets"]}
        self.assertEqual(set(datasets), {"mpas:read", "ecosystems:read", "ordinances:read", "spatial:read"})
        self.assertEqual(datasets["spatial:read"]["target_mode"], "all")
        self.assertNotIn("targets", datasets["spatial:read"])  # never a discovery list
        mpa_targets = {t["id"]: t for t in datasets["mpas:read"]["targets"]}
        self.assertEqual(mpa_targets[str(self.mpas["A"].mpa_id)], {"id": str(self.mpas["A"].mpa_id), "label": "MPA A", "currently_available": True})
        self.assertEqual(mpa_targets[str(self.mpas["B"].mpa_id)], {"id": str(self.mpas["B"].mpa_id), "label": None, "currently_available": False})
        # The same archived MPA stays available for ecosystem records (dataset-specific eligibility).
        self.assertTrue(datasets["ecosystems:read"]["targets"][0]["currently_available"])
        self.assertEqual(datasets["ordinances:read"]["targets"][0]["label"], "ORD-X — Ordinance X")
        text = response.content.decode()
        for forbidden in (str(self.mpas["C"].mpa_id), "MPA C", credential.token, credential.client.token_hash, "contact_email", "purpose"):
            self.assertNotIn(forbidden, text)
        self.assertEqual(body["limits"]["page_size_max"], 100)


class DeclarationGuardTests(TestCase):
    @staticmethod
    def _routes(patterns, prefix=""):
        """Every (full route, view class) in the ROOT urlconf, recursively."""
        from django.urls import URLResolver

        for pattern in patterns:
            if isinstance(pattern, URLResolver):
                yield from DeclarationGuardTests._routes(pattern.url_patterns, prefix + str(pattern.pattern))
            else:
                yield prefix + str(pattern.pattern), getattr(pattern.callback, "view_class", None)

    def test_every_research_route_declares_dataset_and_matching_target_kind(self):
        from django.urls import get_resolver

        routes = list(self._routes(get_resolver().url_patterns))
        research = [(route, view) for route, view in routes if route.startswith("api/v1/research/")]
        # Any routed ResearchAPIView, wherever it is mounted, must sit under the research prefix.
        stray = [route for route, view in routes
                 if isinstance(view, type) and issubclass(view, ResearchAPIView) and not route.startswith("api/v1/research/")]
        self.assertEqual(stray, [])
        self.assertEqual(len(research), len(data_urls.urlpatterns))
        seen_exempt = []
        for route, view in research:
            with self.subTest(route=route):
                self.assertTrue(isinstance(view, type) and issubclass(view, ResearchAPIView), route)
                if view.research_scope_exempt:
                    seen_exempt.append(view)
                    self.assertIsNone(view.required_research_scope)
                    self.assertEqual(view.permission_classes, [IsResearchClient])
                    continue
                self.assertIn(view.required_research_scope, ALLOWED_RESEARCH_SCOPES)
                self.assertIn(view.research_target_kind, TARGET_KINDS)
                self.assertEqual(view.research_target_kind, target_kind_for_scope(view.required_research_scope))
                self.assertIn(HasResearchScope, view.permission_classes)
        self.assertEqual(seen_exempt, [ResearchAccessSummaryView])

    def test_missing_or_invalid_declarations_fail_to_load(self):
        def handler(self, request):
            return Response({})

        bad = [
            {"required_research_scope": "mpas:read", "get": handler},                                       # no kind
            {"required_research_scope": "mpas:read", "research_target_kind": "ordinance", "get": handler},  # wrong kind
            {"required_research_scope": "ordinances:read", "research_target_kind": "mpa", "get": handler},
            {"research_target_kind": "component", "get": handler},                                          # unknown kind
            {"get": handler},                                                                                # handler, no dataset
            {"research_scope_exempt": True, "required_research_scope": "mpas:read", "get": handler},
            {"research_scope_exempt": True, "get": handler},                                                 # keeps HasResearchScope
        ]
        for attributes in bad:
            with self.subTest(attributes=sorted(attributes)):
                with self.assertRaises(ImproperlyConfigured):
                    type("BadView", (ResearchAPIView,), dict(attributes))
        type("GoodView", (ResearchAPIView,), {"required_research_scope": "mpas:read", "research_target_kind": "mpa", "get": handler})


class QueryBudgetTests(TargetFixtures):
    def test_authentication_costs_exactly_two_queries_with_grants(self):
        credential = self.issue({"mpas:read": [self.mpas["A"], self.mpas["B"]], "ordinances:read": "all"})
        authenticate_research_token(credential.token)  # first use writes last_used_at
        with CaptureQueriesContext(connection) as queries:
            principal = authenticate_research_token(credential.token)
        # 1: credential JOIN grant (status, expiry, revocation, confirmation); 2: items LEFT JOIN targets.
        self.assertEqual(len(queries), 2, [q["sql"] for q in queries.captured_queries])
        self.assertEqual(principal.target_scope("mpas:read").ids, frozenset({self.mpas["A"].mpa_id, self.mpas["B"].mpa_id}))
        self.assertTrue(principal.target_scope("ordinances:read").is_all)

    def test_selected_targets_cost_no_extra_queries_per_endpoint(self):
        everything = self.issue({scope: "all" for scope in LIST_URLS})
        selected = self.issue({
            scope: ([self.ordinances["X"], self.ordinances["Y"]] if scope == "ordinances:read" else [self.mpas["A"], self.mpas["B"]])
            for scope in LIST_URLS
        })
        for credential in (everything, selected):
            for url in LIST_URLS.values():
                self.get(url, credential)  # warm-up: first-use credential write

        def count(url, credential):
            with CaptureQueriesContext(connection) as queries:
                self.assertEqual(self.get(url, credential).status_code, 200)
            return len(queries)

        for scope, url in LIST_URLS.items():
            self.assertEqual(count(url, selected), count(url, everything), scope)


class TargetScopePrimitiveTests(TestCase):
    """Pure helpers of access_scope (no request involved)."""

    def test_sql_target_clause_binds_ids_and_fails_closed(self):
        from .access_scope import ALL_TARGETS, NO_TARGETS, TargetScope, sql_target_clause

        self.assertEqual(sql_target_clause(ALL_TARGETS, "c.mpa_id"), ("TRUE", []))
        first, second = uuid.UUID(int=2), uuid.UUID(int=1)
        clause, params = sql_target_clause(TargetScope("selected", frozenset({first, second})), "c.mpa_id")
        self.assertEqual(clause, "c.mpa_id = ANY(%s::uuid[])")
        self.assertEqual(params, [[str(second), str(first)]])  # bound, sorted, never interpolated
        clause, params = sql_target_clause(NO_TARGETS, "c.mpa_id")
        self.assertEqual(params, [[]])
        with connection.cursor() as cursor:  # an empty selection matches nothing
            cursor.execute(f"SELECT count(*) FROM (SELECT %s::uuid AS mpa_id) c WHERE {clause}", [str(first), *params])
            self.assertEqual(cursor.fetchone()[0], 0)

    def test_narrowing_never_widens(self):
        from .access_scope import ALL_TARGETS, TargetScope

        inside, outside = uuid.uuid4(), uuid.uuid4()
        selected = TargetScope("selected", frozenset({inside}))
        self.assertEqual(selected.narrowed_to(inside).ids, frozenset({inside}))
        self.assertEqual(selected.narrowed_to(outside).ids, frozenset())
        self.assertEqual(ALL_TARGETS.narrowed_to(outside).ids, frozenset({outside}))
