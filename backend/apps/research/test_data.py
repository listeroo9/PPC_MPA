import json
import os
import unittest
import uuid
from datetime import timedelta
from urllib.parse import parse_qs, urlparse

from django.core.cache import cache
from django.db import IntegrityError, connection, transaction
from django.contrib.gis.geos import GEOSGeometry
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    Mpa,
    MpaComponentBoundaryVersion,
    ResearchApiAccessLog,
    Role,
    User,
)
from apps.identity.services import issue_login_tokens

from .services import issue_research_client

HMAC_KEY = "research-data-tests-hmac-key"
LIST_URL = "/api/v1/research/mpas/"
GEOJSON_URL = "/api/v1/research/mpas.geojson"

# Parent 1.0 x 1.0 degrees near the Philippines (lon 119-120, lat 10-11).
# Written CLOCKWISE on purpose: the API must emit RFC 7946 counter-clockwise rings.
PARENT_CW = "MULTIPOLYGON(((119 10,119 11,120 11,120 10,119 10)))"
CHILD_A = "MULTIPOLYGON(((119.1 10.1,119.2 10.1,119.2 10.2,119.1 10.2,119.1 10.1)))"
CHILD_B = "MULTIPOLYGON(((119.5 10.5,119.6 10.5,119.6 10.6,119.5 10.6,119.5 10.5)))"
OTHER_TOP = "MULTIPOLYGON(((121 10,122 10,122 11,121 11,121 10)))"

SCOPE_LABELS = {"mpas": "mpas:read", "spatial": "spatial:read"}


def _geom(wkt):
    return GEOSGeometry(wkt, srid=4326)


def _signed_area(ring):
    return sum(
        ring[i][0] * ring[(i + 1) % len(ring)][1] - ring[(i + 1) % len(ring)][0] * ring[i][1]
        for i in range(len(ring))
    ) / 2


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class ResearchDataApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.assertTrue(connection.settings_dict["NAME"].startswith("test_"))
        now = timezone.now()
        self.admin = self._user("admin", "data-admin")
        self.staff = self._user("staff", "data-staff")
        self.api = APIClient()
        self.tokens = {}
        for label, scopes in {
            "mpas": ["mpas:read"],
            "spatial": ["spatial:read"],
            "both": ["mpas:read", "spatial:read"],
        }.items():
            self.tokens[label] = issue_research_client(
                actor=self.admin,
                name=f"Data test {label}",
                organization="Test University",
                contact_email="data-test@example.invalid",
                purpose="Research data endpoint tests",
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
            mpa_id=uuid.uuid4(),
            name=name,
            mpa_type="marine reserve",
            status="active",
            declared_area_ha="1234.5000",
            created_by=self.admin,
            archive_reason=None,
            legacy_mpa_id=f"legacy-{uuid.uuid4().hex[:8]}",
            created_at=now,
            updated_at=now,
        )
        values.update(overrides)
        return Mpa.objects.create(**values)

    def component(self, mpa, name, parent=None, order=0, status="active", boundary_wkt=None, verification="unreviewed"):
        component_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, name, component_type, "
                "parent_component_id, status, display_order, retired_at, verification_status, boundary) "
                "VALUES (%s, %s, %s, 'reserve', %s, %s, %s, %s, %s, ST_GeomFromText(%s, 4326))",
                [
                    component_id, mpa.mpa_id, name, parent, status, order,
                    timezone.now() if status == "retired" else None,
                    verification, boundary_wkt,
                ],
            )
        return component_id

    def version(self, component_id, status="current", verification="verified", wkt=PARENT_CW, **extra):
        now = timezone.now()
        return MpaComponentBoundaryVersion.objects.create(
            boundary_version_id=uuid.uuid4(),
            spatial_component_id=component_id,
            geometry=_geom(wkt),
            status=status,
            verification_status=verification,
            verified_by=self.admin,
            verified_at=now,
            verification_note="INTERNAL reviewer note",
            source_checked=True,
            created_by=self.admin,
            created_at=now,
            updated_at=now,
            coordinate_source={"rawCoordinateText": "INTERNAL RAW SOURCE"},
            **extra,
        )

    def eligible_component(self, mpa, name, parent=None, order=0, wkt=PARENT_CW, **extra):
        component_id = self.component(mpa, name, parent=parent, order=order)
        return component_id, self.version(component_id, wkt=wkt, **extra)

    def hierarchy(self, name="St Paul-like"):
        mpa = self.mpa(name)
        parent, parent_version = self.eligible_component(mpa, "Main", order=0, declared_area_ha="900.0000")
        child_a, _ = self.eligible_component(mpa, "Child A", parent=parent, order=1, wkt=CHILD_A, declared_area_ha="10.5000")
        child_b, _ = self.eligible_component(mpa, "Child B", parent=parent, order=2, wkt=CHILD_B)
        return mpa, parent, parent_version, child_a, child_b

    def get(self, path, token="both", accept=None, **extra):
        headers = {}
        if token is not None:
            plaintext = self.tokens[token].token if token in self.tokens else token
            headers["HTTP_AUTHORIZATION"] = f"Bearer {plaintext}"
        if accept:
            headers["HTTP_ACCEPT"] = accept
        headers.update(extra)
        return self.api.get(path, **headers)

    def boundary_url(self, mpa, suffix="boundary/"):
        return f"{LIST_URL}{mpa.mpa_id}/{suffix}"

    # ---------- authentication, scope, method ----------
    def test_scope_separation_and_credential_errors(self):
        mpa = self.mpa()
        self.eligible_component(mpa, "Only")
        self.assertEqual(self.get(LIST_URL, "mpas").status_code, 200)
        self.assertEqual(self.get(f"{LIST_URL}{mpa.mpa_id}/", "mpas").status_code, 200)
        self.assertEqual(self.get(self.boundary_url(mpa), "mpas").status_code, 403)
        self.assertEqual(self.get(self.boundary_url(mpa, "boundary.geojson"), "mpas").status_code, 403)
        self.assertEqual(self.get(GEOJSON_URL, "mpas").status_code, 403)
        self.assertEqual(self.get(self.boundary_url(mpa), "spatial").status_code, 200)
        self.assertEqual(self.get(self.boundary_url(mpa, "boundary.geojson"), "spatial").status_code, 200)
        self.assertEqual(self.get(GEOJSON_URL, "spatial").status_code, 200)
        self.assertEqual(self.get(LIST_URL, "spatial").status_code, 403)
        self.assertEqual(self.get(f"{LIST_URL}{mpa.mpa_id}/", "spatial").status_code, 403)
        self.assertEqual(self.get(LIST_URL, None).status_code, 401)
        self.assertEqual(self.get(GEOJSON_URL, "ppcr_" + "0" * 12 + "_" + "a" * 43).status_code, 401)

    def test_read_only_methods_and_query_credentials_refused(self):
        for method in ("post", "put", "patch", "delete"):
            response = getattr(self.api, method)(
                LIST_URL, {}, format="json", HTTP_AUTHORIZATION=f"Bearer {self.tokens['both'].token}"
            )
            self.assertEqual(response.status_code, 405, method)
        auth = f"Bearer {self.tokens['both'].token}"
        self.assertEqual(self.api.head(LIST_URL, HTTP_AUTHORIZATION=auth).status_code, 200)
        self.assertEqual(self.api.options(LIST_URL, HTTP_AUTHORIZATION=auth).status_code, 200)
        self.assertEqual(self.get(f"{LIST_URL}?api_key={self.tokens['both'].token}").status_code, 400)
        self.assertEqual(self.get(f"{GEOJSON_URL}?token=abc").status_code, 400)

    def test_dashboard_jwts_and_research_tokens_stay_separate(self):
        for user in (self.admin, self.staff):
            access = issue_login_tokens(user)["access"]
            for path in (LIST_URL, GEOJSON_URL):
                self.assertEqual(self.get(path, access).status_code, 401)
        for path in ("/api/v1/mpas/", "/api/v1/auth/me/", "/api/v1/admin/research-api-clients/"):
            self.assertIn(self.get(path, "both").status_code, {401, 403}, path)

    # ---------- MPA eligibility ----------
    def test_only_active_unarchived_undeleted_mpas_are_visible(self):
        ok = self.mpa("Eligible MPA")
        self.eligible_component(ok, "Zone")
        hidden = {
            "archived": self.mpa("Archived MPA", status="archived", archived_at=timezone.now(), archive_reason="INTERNAL"),
            "deleted": self.mpa("Deleted MPA", deleted_at=timezone.now()),
            "pending": self.mpa("Pending MPA", status="pending"),
            "review": self.mpa("Review MPA", status="review"),
        }
        for mpa in hidden.values():
            self.eligible_component(mpa, "Zone")
        names = [row["name"] for row in self.get(LIST_URL).json()["results"]]
        self.assertEqual(names, ["Eligible MPA"])
        for label, mpa in hidden.items():
            for suffix in ("", "boundary/", "boundary.geojson"):
                self.assertEqual(self.get(f"{LIST_URL}{mpa.mpa_id}/{suffix}").status_code, 404, (label, suffix))
        self.assertEqual(self.get(f"{LIST_URL}{uuid.uuid4()}/").status_code, 404)
        features = self.get(GEOJSON_URL).json()["features"]
        self.assertEqual({f["properties"]["mpa_name"] for f in features}, {"Eligible MPA"})

    # ---------- strict boundary eligibility ----------
    def test_only_current_verified_active_component_boundaries_are_included(self):
        mpa = self.mpa()
        good, _ = self.eligible_component(mpa, "GOOD")
        excluded_states = [
            ("draft", "unreviewed"), ("pending", "unreviewed"), ("rejected", "rejected"),
            ("historical", "verified"), ("current", "unreviewed"), ("current", None),
            ("current", "rejected"), ("current", "reviewed"), ("draft", "verified"),
            ("pending", "verified"), ("rejected", "verified"), ("historical", None),
        ]
        for index, (status, verification) in enumerate(excluded_states):
            component_id = self.component(mpa, f"EXCLUDED {status}/{verification}", order=index + 1)
            self.version(component_id, status=status, verification=verification)
        retired = self.component(mpa, "EXCLUDED retired", order=50, status="retired")
        self.version(retired, status="current", verification="verified")
        # Legacy geometry on the component row, even marked verified, has no version -> excluded.
        self.component(mpa, "EXCLUDED legacy boundary", order=51, boundary_wkt=PARENT_CW, verification="verified")
        # Component-level "verified" must not vouch for an unverified Current boundary.
        vouched = self.component(mpa, "EXCLUDED component-verified only", order=53, verification="verified")
        self.version(vouched, status="current", verification="unreviewed")
        # A component whose only Current+Verified boundary is superseded by a historical one.
        superseded = self.component(mpa, "EXCLUDED superseded", order=52)
        self.version(superseded, status="historical", verification="verified")
        self.version(superseded, status="draft", verification="unreviewed")

        for url in (self.boundary_url(mpa), self.boundary_url(mpa, "boundary.geojson")):
            body = self.get(url).json()
            names = (
                [c["component_name"] for c in body["components"]]
                if "components" in body
                else [f["properties"]["component_name"] for f in body["features"]]
            )
            self.assertEqual(names, ["GOOD"], url)
        self.assertNotIn("EXCLUDED", self.get(GEOJSON_URL).content.decode())

    def test_database_rejects_current_boundary_without_usable_geometry(self):
        # Impossible-by-constraint states are asserted here instead of faked as fixtures.
        mpa = self.mpa()
        component_id = self.component(mpa, "Constraint probe")
        with self.assertRaises(IntegrityError), transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute(
                    "INSERT INTO mpa_component_boundary_versions (boundary_version_id, spatial_component_id, status, geometry) "
                    "VALUES (%s, %s, 'current', NULL)",
                    [uuid.uuid4(), component_id],
                )

    # ---------- hierarchy and extent ----------
    def test_hierarchy_is_preserved_and_children_do_not_inflate_extent(self):
        mpa, parent, parent_version, child_a, child_b = self.hierarchy()
        body = self.get(self.boundary_url(mpa)).json()
        self.assertEqual(body["mpa_id"], str(mpa.mpa_id))
        by_name = {c["component_name"]: c for c in body["components"]}
        self.assertEqual(set(by_name), {"Main", "Child A", "Child B"})
        self.assertIsNone(by_name["Main"]["parent_component_id"])
        self.assertEqual(by_name["Child A"]["parent_component_id"], str(parent))
        self.assertEqual(by_name["Child B"]["parent_component_id"], str(parent))
        self.assertEqual([c["display_order"] for c in body["components"]], [0, 1, 2])
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT ST_Area(geometry::geography)/10000.0 FROM mpa_component_boundary_versions WHERE boundary_version_id=%s",
                [parent_version.boundary_version_id],
            )
            parent_area = float(cursor.fetchone()[0])
        self.assertTrue(body["extent_complete"])
        self.assertAlmostEqual(body["extent_area_ha"], parent_area, places=3)
        self.assertAlmostEqual(by_name["Main"]["calculated_area_ha"], parent_area, places=3)
        children_total = by_name["Child A"]["calculated_area_ha"] + by_name["Child B"]["calculated_area_ha"]
        self.assertGreater(children_total, 0)
        self.assertLess(body["extent_area_ha"], parent_area + children_total, "children must not be added to the extent")
        self.assertEqual(body["extent"]["type"], "MultiPolygon")
        self.assertEqual(by_name["Main"]["declared_area_ha"], 900.0)
        self.assertEqual(by_name["Child B"]["declared_area_ha"], None)

    def test_partial_mpa_returns_eligible_parts_without_extent_and_drops_orphans(self):
        mpa = self.mpa("Partial MPA")
        top_ok, _ = self.eligible_component(mpa, "Top OK", order=0, wkt=PARENT_CW)
        top_draft = self.component(mpa, "Top Draft", order=1)
        self.version(top_draft, status="draft", verification="unreviewed", wkt=OTHER_TOP)
        orphan, _ = self.eligible_component(mpa, "Orphan child", parent=top_draft, order=2, wkt=CHILD_A)
        kept, _ = self.eligible_component(mpa, "Kept child", parent=top_ok, order=3, wkt=CHILD_B)
        body = self.get(self.boundary_url(mpa)).json()
        self.assertEqual([c["component_name"] for c in body["components"]], ["Top OK", "Kept child"])
        self.assertIsNone(body["extent"])
        self.assertIsNone(body["extent_area_ha"])
        self.assertFalse(body["extent_complete"])
        ids = {c["component_id"] for c in body["components"]}
        for component in body["components"]:
            self.assertTrue(component["parent_component_id"] is None or component["parent_component_id"] in ids)
        self.assertNotIn(str(orphan), json.dumps(body))

    def test_mpa_without_any_eligible_boundary_is_200_and_empty(self):
        mpa = self.mpa("No geometry yet")
        draft = self.component(mpa, "Draft only")
        self.version(draft, status="draft", verification="unreviewed")
        body = self.get(self.boundary_url(mpa)).json()
        self.assertEqual((body["components"], body["extent"], body["extent_complete"]), ([], None, False))
        geo = self.get(self.boundary_url(mpa, "boundary.geojson")).json()
        self.assertEqual((geo["type"], geo["features"], geo["numberMatched"]), ("FeatureCollection", [], 0))
        self.assertEqual(self.get(f"{LIST_URL}{mpa.mpa_id}/").status_code, 200)

    # ---------- GeoJSON ----------
    def test_geojson_is_a_valid_rfc7946_feature_collection(self):
        mpa, parent, *_ = self.hierarchy()
        for accept, expected in [
            (None, "application/geo+json"),
            ("*/*", "application/geo+json"),
            ("application/geo+json", "application/geo+json"),
            ("application/json", "application/json"),
        ]:
            response = self.get(self.boundary_url(mpa, "boundary.geojson"), accept=accept)
            self.assertEqual(response.status_code, 200, accept)
            self.assertTrue(response["Content-Type"].startswith(expected), (accept, response["Content-Type"]))
        body = self.get(self.boundary_url(mpa, "boundary.geojson"), accept="application/geo+json").json()
        self.assertEqual(body["type"], "FeatureCollection")
        self.assertNotIn("crs", body)
        self.assertEqual((body["numberMatched"], body["numberReturned"]), (3, 3))
        expected_keys = {
            "mpa_id", "mpa_name", "mpa_type", "component_id", "component_name", "component_type",
            "parent_component_id", "display_order", "is_top_level", "boundary_version_id",
            "declared_area_ha", "calculated_area_ha", "effective_date",
        }
        for feature in body["features"]:
            self.assertEqual(feature["type"], "Feature")
            self.assertEqual(feature["id"], feature["properties"]["component_id"])
            self.assertEqual(set(feature), {"type", "id", "geometry", "properties"})
            self.assertEqual(set(feature["properties"]), expected_keys)
            self.assertEqual(feature["geometry"]["type"], "MultiPolygon")
            self.assertEqual(feature["properties"]["mpa_name"], "St Paul-like")
            self.assertIsInstance(feature["properties"]["calculated_area_ha"], float)
            for polygon in feature["geometry"]["coordinates"]:
                for ring_index, ring in enumerate(polygon):
                    for lon, lat in ring:
                        self.assertTrue(-180 <= lon <= 180 and -90 <= lat <= 90)
                        self.assertGreater(lon, lat, "coordinates must be [longitude, latitude]")
                    # Exterior rings counter-clockwise (the CW fixture must have been reoriented).
                    self.assertGreater(_signed_area(ring), 0) if ring_index == 0 else self.assertLess(_signed_area(ring), 0)
        main = next(f for f in body["features"] if f["properties"]["component_name"] == "Main")
        self.assertTrue(main["properties"]["is_top_level"])
        self.assertFalse(next(f for f in body["features"] if f["properties"]["component_name"] == "Child A")["properties"]["is_top_level"])

    def test_collection_geojson_paginates_by_mpa_with_sanitized_links(self):
        first, *_ = self.hierarchy("A hierarchy MPA")
        for name in ("B MPA", "C MPA"):
            mpa = self.mpa(name)
            self.eligible_component(mpa, f"{name} zone")
        page_one = self.get(f"{GEOJSON_URL}?page_size=1&utm_source=newsletter&session=abc").json()
        self.assertEqual({f["properties"]["mpa_name"] for f in page_one["features"]}, {"A hierarchy MPA"})
        self.assertEqual((page_one["numberReturned"], page_one["numberMatched"]), (3, 5))
        self.assertIsNone(page_one["previous"])
        next_url = urlparse(page_one["next"])
        self.assertEqual(next_url.path, GEOJSON_URL)
        self.assertEqual(parse_qs(next_url.query), {"page": ["2"], "page_size": ["1"]})
        self.assertNotIn("utm_source", page_one["next"])
        self.assertNotIn("session", page_one["next"])
        page_two = self.get(f"{GEOJSON_URL}?page=2&page_size=1&utm_source=x").json()
        self.assertEqual([f["properties"]["mpa_name"] for f in page_two["features"]], ["B MPA"])
        previous = urlparse(page_two["previous"])
        self.assertEqual(parse_qs(previous.query), {"page_size": ["1"]})
        self.assertEqual(parse_qs(urlparse(page_two["next"]).query), {"page": ["3"], "page_size": ["1"]})
        self.assertEqual(self.get(f"{GEOJSON_URL}?page=9").status_code, 404)
        self.assertEqual(self.get(f"{GEOJSON_URL}?page_size=abc").status_code, 400)

    def test_json_list_links_are_sanitized_too(self):
        for name in ("A", "B", "C"):
            self.mpa(name)
        body = self.get(f"{LIST_URL}?page_size=2&tracking=1&sessionid=zzz", "mpas").json()
        self.assertEqual(body["count"], 3)
        self.assertEqual(len(body["results"]), 2)
        self.assertEqual(parse_qs(urlparse(body["next"]).query), {"page": ["2"], "page_size": ["2"]})
        self.assertNotIn("tracking", body["next"])
        self.assertNotIn("sessionid", body["next"])

    # ---------- privacy ----------
    def test_no_internal_or_identity_fields_are_exposed(self):
        mpa, *_ = self.hierarchy()
        listing = self.get(LIST_URL, "mpas").json()["results"][0]
        self.assertEqual(
            set(listing),
            {"id", "name", "short_name", "mpa_type", "sitio", "barangay", "municipality", "province",
             "declared_area_ha", "boundary", "location_description", "status", "date_established",
             "public_description", "public_history", "created_at", "updated_at"},
        )
        self.assertIsInstance(listing["declared_area_ha"], float)
        self.assertEqual(set(listing["boundary"]), {"available", "calculated_area_ha", "component_count"})
        detail = self.get(f"{LIST_URL}{mpa.mpa_id}/", "mpas").json()
        self.assertEqual(set(detail), set(listing))
        boundary = self.get(self.boundary_url(mpa)).json()
        self.assertEqual(set(boundary), {"mpa_id", "mpa_name", "mpa_type", "extent", "extent_area_ha", "extent_complete", "components"})
        self.assertEqual(
            set(boundary["components"][0]),
            {"component_id", "component_name", "component_type", "parent_component_id", "display_order",
             "boundary_version_id", "declared_area_ha", "calculated_area_ha", "effective_date", "geometry"},
        )
        everything = "".join(
            self.get(url).content.decode()
            for url in (LIST_URL, f"{LIST_URL}{mpa.mpa_id}/", self.boundary_url(mpa),
                        self.boundary_url(mpa, "boundary.geojson"), GEOJSON_URL)
        )
        forbidden = [
            str(self.admin.pk), self.admin.email, "INTERNAL reviewer note", "INTERNAL RAW SOURCE",
            "verified_by", "created_by", "archived_by", "archive_reason", "legacy_mpa_id", "legacy-",
            "verification_note", "source_checked", "coordinate_source", "token_hash", "source_ordinance",
            "verification_status", "geometry_status", self.tokens["both"].token,
            self.tokens["both"].token.split("_", 2)[2],
        ]
        for needle in forbidden:
            self.assertNotIn(needle, everything, needle)

    # ---------- headers ----------
    def test_every_dataset_response_is_private_no_store_and_varies_on_authorization(self):
        mpa = self.mpa()
        self.eligible_component(mpa, "Zone")
        responses = {
            "list": self.get(LIST_URL),
            "detail": self.get(f"{LIST_URL}{mpa.mpa_id}/"),
            "boundary": self.get(self.boundary_url(mpa)),
            "boundary.geojson": self.get(self.boundary_url(mpa, "boundary.geojson")),
            "mpas.geojson": self.get(GEOJSON_URL),
            "403": self.get(LIST_URL, "spatial"),
            "404": self.get(f"{LIST_URL}{uuid.uuid4()}/"),
            "401": self.get(LIST_URL, None),
            "head": self.api.head(LIST_URL, HTTP_AUTHORIZATION=f"Bearer {self.tokens['both'].token}"),
        }
        for label, response in responses.items():
            self.assertEqual(response["Cache-Control"], "private, no-store", label)
            self.assertIn("Authorization", response["Vary"], label)

    # ---------- access log / throttling ----------
    def test_requests_are_access_logged_with_scope_and_counts_without_credentials(self):
        mpa, *_ = self.hierarchy()
        self.get(LIST_URL, "both")
        self.get(self.boundary_url(mpa) + "?foo=bar", "both")
        self.get(GEOJSON_URL, "both")
        self.get(LIST_URL, "spatial")
        logs = {(log.path, log.status_code): log for log in ResearchApiAccessLog.objects.all()}
        self.assertEqual(logs[(LIST_URL, 200)].scope, "mpas:read")
        self.assertEqual(logs[(LIST_URL, 200)].result_count, 1)
        self.assertEqual(logs[(f"{LIST_URL}{mpa.mpa_id}/boundary/", 200)].scope, "spatial:read")
        self.assertEqual(logs[(f"{LIST_URL}{mpa.mpa_id}/boundary/", 200)].result_count, 3)
        self.assertEqual(logs[(GEOJSON_URL, 200)].result_count, 3)
        self.assertEqual(logs[(LIST_URL, 403)].scope, "mpas:read")
        for log in logs.values():
            self.assertNotIn("?", log.path)
            self.assertNotIn(self.tokens["both"].token, f"{log.path}{log.user_agent}")

    def test_query_count_does_not_grow_with_number_of_mpas(self):
        def count(path):
            with CaptureQueriesContext(connection) as queries:
                self.assertEqual(self.get(path).status_code, 200)
            return len(queries)

        for index in range(2):
            mpa, *_ = self.hierarchy(f"Scale {index}")
        for path in (LIST_URL, GEOJSON_URL):
            count(path)  # warm-up: a credential's first request also does the coalesced last_used_at write
        small = {path: count(path) for path in (LIST_URL, GEOJSON_URL)}
        for index in range(2, 6):
            self.hierarchy(f"Scale {index}")
        large = {path: count(path) for path in (LIST_URL, GEOJSON_URL)}
        self.assertEqual(small, large)

    # ---------- MPA boundary summary (Research data contract cleanup) ----------
    def mpa_row(self, mpa):
        listing = {row["id"]: row for row in self.get(LIST_URL + "?page_size=100", "mpas").json()["results"]}
        detail = self.get(f"{LIST_URL}{mpa.mpa_id}/", "mpas").json()
        self.assertEqual(listing[str(mpa.mpa_id)]["boundary"], detail["boundary"], "list and detail agree")
        return detail

    def geojson_feature_count(self, mpa):
        return len(self.get(self.boundary_url(mpa, "boundary.geojson")).json()["features"])

    def test_boundary_summary_equals_the_spatial_output_and_keeps_declared_area_distinct(self):
        mpa, *_ = self.hierarchy("Summary MPA")
        Mpa.objects.filter(pk=mpa.mpa_id).update(declared_area_ha="70.0000")
        body = self.get(self.boundary_url(mpa)).json()
        row = self.mpa_row(mpa)
        boundary = row["boundary"]
        self.assertTrue(boundary["available"])
        self.assertAlmostEqual(boundary["calculated_area_ha"], body["extent_area_ha"], places=9)
        self.assertEqual(boundary["component_count"], len(body["components"]))
        self.assertEqual(boundary["component_count"], self.geojson_feature_count(mpa))
        self.assertEqual(boundary["component_count"], 3, "all levels, so the zones are counted")
        # Declared (MPA record) and calculated (GIS) areas are separate values and neither overwrites the other.
        self.assertEqual(row["declared_area_ha"], 70.0)
        self.assertNotAlmostEqual(row["declared_area_ha"], boundary["calculated_area_ha"], places=1)
        self.assertEqual(set(boundary), {"available", "calculated_area_ha", "component_count"})

    def test_boundary_summary_never_falls_back_to_non_current_verified_geometry(self):
        mpa = self.mpa("No eligible geometry")
        for index, (status, verification) in enumerate([
            ("draft", "unreviewed"), ("pending", "unreviewed"), ("rejected", "rejected"), ("historical", "verified"),
            ("current", "unreviewed"), ("current", None), ("current", "rejected"), ("draft", "verified"),
        ]):
            component_id = self.component(mpa, f"EXCLUDED {status}/{verification}", order=index)
            self.version(component_id, status=status, verification=verification)
        retired = self.component(mpa, "EXCLUDED retired", order=50, status="retired")
        self.version(retired, status="current", verification="verified")
        self.component(mpa, "EXCLUDED legacy boundary", order=51, boundary_wkt=PARENT_CW, verification="verified")
        self.assertEqual(self.mpa_row(mpa)["boundary"], {"available": False, "calculated_area_ha": None, "component_count": 0})
        self.assertEqual(self.geojson_feature_count(mpa), 0)
        bare = self.mpa("No components at all")
        self.assertEqual(self.mpa_row(bare)["boundary"], {"available": False, "calculated_area_ha": None, "component_count": 0})

    def test_boundary_summary_for_an_incomplete_hierarchy_has_no_area_and_drops_orphans(self):
        mpa = self.mpa("Partial summary")
        top_ok, _ = self.eligible_component(mpa, "Top OK", order=0, wkt=PARENT_CW)
        top_draft = self.component(mpa, "Top Draft", order=1)
        self.version(top_draft, status="draft", verification="unreviewed", wkt=OTHER_TOP)
        self.eligible_component(mpa, "Orphan child", parent=top_draft, order=2, wkt=CHILD_A)
        self.eligible_component(mpa, "Kept child", parent=top_ok, order=3, wkt=CHILD_B)
        spatial = self.get(self.boundary_url(mpa)).json()
        self.assertFalse(spatial["extent_complete"])
        boundary = self.mpa_row(mpa)["boundary"]
        self.assertEqual(boundary, {"available": True, "calculated_area_ha": None, "component_count": 2})
        self.assertEqual(boundary["component_count"], len(spatial["components"]))
        self.assertEqual(boundary["component_count"], self.geojson_feature_count(mpa))

    def test_boundary_summary_contains_no_coordinates_and_mpa_records_stay_non_spatial(self):
        mpa, *_ = self.hierarchy("Summary only MPA")
        text = self.get(LIST_URL + "?page_size=100", "mpas").content.decode() + self.get(f"{LIST_URL}{mpa.mpa_id}/", "mpas").content.decode()
        for needle in ("coordinates", "geometry", "MultiPolygon", "Polygon", "119.1", "extent", "boundary_version_id", "effective_date"):
            self.assertNotIn(needle, text, needle)
        self.assertIn('"boundary"', text)

    def test_archived_and_inactive_mpas_have_no_summary_because_they_are_not_listed(self):
        archived = self.mpa("Archived summary", status="archived", archived_at=timezone.now(), archive_reason="closed")
        self.eligible_component(archived, "Zone")
        names = [row["name"] for row in self.get(LIST_URL + "?page_size=100", "mpas").json()["results"]]
        self.assertNotIn("Archived summary", names)
        self.assertEqual(self.get(f"{LIST_URL}{archived.mpa_id}/", "mpas").status_code, 404)

    def test_summary_matches_spatial_for_several_mpas_in_one_page(self):
        built = [self.hierarchy(f"Multi {index}")[0] for index in range(3)]
        single = self.mpa("Single zone")
        self.eligible_component(single, "Only", wkt=OTHER_TOP)
        built.append(single)
        rows = {row["id"]: row["boundary"] for row in self.get(LIST_URL + "?page_size=100", "mpas").json()["results"]}
        for mpa in built:
            spatial = self.get(self.boundary_url(mpa)).json()
            summary = rows[str(mpa.mpa_id)]
            self.assertAlmostEqual(summary["calculated_area_ha"], spatial["extent_area_ha"], places=9)
            self.assertEqual(summary["component_count"], len(spatial["components"]))
