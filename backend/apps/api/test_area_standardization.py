"""Spatial area standardization: PostGIS is the one calculated-area authority.

Every calculated area the API exposes is ``ST_Area(geometry::geography) / 10000``
(WGS84 ellipsoid, hectares) of exactly the geometry in the same response. These
tests pin the values against the shared reference corpus (also used by the
frontend estimator tests), the batched extent semantics, the public projection,
the operational endpoints, query counts and access rules.
"""

import json
from decimal import Decimal
import os
import time
import unittest
import uuid
from pathlib import Path

from django.contrib.gis.geos import GEOSGeometry
from django.db import connection, transaction
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.api.approval_serializers import ApprovalRequestSerializer
from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    PUBLIC_MPA_LEGAL_CACHE_KEY,
    _DEPENDENT_NAMESPACES,
)
from apps.domain.models import MpaComponentBoundaryVersion
from apps.domain.services.publication import list_public_mpa_projections
from apps.domain.services.spatial import (
    calculate_current_extents,
    calculate_geometry_area_hectares,
    calculate_mpa_extent,
    geometry_area_hectares_or_none,
)
from apps.research.selectors import _component_rows

REFERENCE = json.loads(
    (Path(__file__).resolve().parents[3] / "src" / "app" / "test-fixtures" / "areaReference.json").read_text(
        encoding="utf-8"
    )
)
REFERENCE_BY_NAME = {item["name"]: item for item in REFERENCE["cases"]}


def _geojson(name):
    return json.dumps(REFERENCE_BY_NAME[name]["geometry"])


def _square(x, y, size):
    return (
        f"MULTIPOLYGON((({x} {y}, {x + size} {y}, {x + size} {y + size}, "
        f"{x} {y + size}, {x} {y})))"
    )


class CacheKeyContractTests(unittest.TestCase):
    """C3: the payload shape changed, so it is served under a new key; the legal payload still depends on it."""

    def test_public_mpa_cache_key_is_v3_and_keeps_its_dependants(self):
        self.assertEqual(PUBLIC_MPA_CACHE_KEY, "public:mpas:v3")
        self.assertEqual(_DEPENDENT_NAMESPACES[PUBLIC_MPA_CACHE_KEY], (PUBLIC_MPA_LEGAL_CACHE_KEY,))


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class AreaStandardizationDatabaseTests(unittest.TestCase):
    def setUp(self):
        from apps.domain.models import Role, User

        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        now = timezone.now()
        self.staff = User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code="staff"),
            email=f"area-staff-{uuid.uuid4().hex}@example.invalid",
            display_name="area-staff",
            status="active",
            created_at=now,
            updated_at=now,
        )
        self.client = APIClient()

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    # Fixtures -----------------------------------------------------------------

    def _authenticate(self):
        from apps.api.tests import _session_access_token

        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {_session_access_token(self.staff)}")

    def _mpa(self, name="Area Test MPA", declared=None):
        mpa_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, declared_area_ha) VALUES (%s, %s, 'marine sanctuary', %s)",
                [mpa_id, f"{name} {mpa_id.hex[:6]}", declared],
            )
        return mpa_id

    def _component(self, mpa_id, name, *, parent_id=None, status="active", legacy_geojson=None, verification="unreviewed"):
        component_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, parent_component_id, name, component_type, status, "
                "retired_at, verification_status, boundary) "
                "VALUES (%s, %s, %s, %s, 'zone', %s, %s, %s, "
                "CASE WHEN %s::text IS NULL THEN NULL ELSE ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)) END)",
                [
                    component_id, mpa_id, parent_id, name, status,
                    timezone.now() if status == "retired" else None,
                    verification, legacy_geojson, legacy_geojson,
                ],
            )
        return component_id

    def _version(self, component_id, *, wkt=None, geojson=None, status="current", verification="verified", created_at=None, declared=None):
        version_id = uuid.uuid4()
        geometry_sql = (
            "ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326))" if geojson is not None
            else "ST_GeomFromText(%s, 4326)"
        )
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions "
                "(boundary_version_id, spatial_component_id, geometry, status, verification_status, created_at, declared_area_ha) "
                f"VALUES (%s, %s, {geometry_sql}, %s, %s, %s, %s)",
                [version_id, component_id, geojson if geojson is not None else wkt, status, verification,
                 created_at or timezone.now(), declared],
            )
        return version_id

    def _stored_geometry(self, version_id):
        return MpaComponentBoundaryVersion.objects.get(pk=version_id).geometry

    def _public(self, mpa_id):
        return next(
            (item for item in list_public_mpa_projections() if item["id"] == str(mpa_id)),
            None,
        )

    # A1 / reference -------------------------------------------------------------

    def test_reference_corpus_matches_this_postgis(self):
        """Recomputes the shared references (PostGIS 3.6.2 / PROJ 8.2.1); a drift would fail here first."""
        for item in REFERENCE["cases"]:
            with self.subTest(item["name"]):
                geometry = GEOSGeometry(json.dumps(item["geometry"]), srid=4326)
                area = geometry_area_hectares_or_none(geometry)
                self.assertIsNotNone(area)
                self.assertLessEqual(abs(area - item["postgisAreaHa"]), 1e-9 * item["postgisAreaHa"])

    def test_canonical_helper_equals_the_existing_area_calculation_exactly(self):
        for name in ("real: Site 4", "real: Lacson Reef Marine Sanctuary", "real: Chicken Island Marine Sanctuary"):
            geometry = GEOSGeometry(_geojson(name), srid=4326)
            self.assertEqual(geometry_area_hectares_or_none(geometry), calculate_geometry_area_hectares(geometry))
        self.assertEqual(
            round(geometry_area_hectares_or_none(GEOSGeometry(_geojson("real: Site 4"), srid=4326)), 3),
            6.238,
        )

    # A8 ---------------------------------------------------------------------------

    def test_missing_empty_and_invalid_geometry_give_null_without_breaking_the_transaction(self):
        bowtie = GEOSGeometry("MULTIPOLYGON(((118 9, 118.1 9.1, 118.1 9, 118 9.1, 118 9)))", srid=4326)
        empty = GEOSGeometry("MULTIPOLYGON EMPTY", srid=4326)
        for label, geometry in (("none", None), ("empty", empty), ("bowtie", bowtie)):
            with self.subTest(label):
                self.assertIsNone(geometry_area_hectares_or_none(geometry))
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
            self.assertEqual(cursor.fetchone()[0], 1)

    # A2 / A3 / A6 / S1 ---------------------------------------------------------------

    def test_identical_geometry_gives_bit_identical_values_across_public_operational_research_and_approval(self):
        mpa_id = self._mpa("Turtle Bay")
        component_id = self._component(mpa_id, "Site 4")
        version_id = self._version(component_id, geojson=_geojson("real: Site 4"))

        public = self._public(mpa_id)
        public_value = public["spatial_components"][0]["calculated_area_ha"]

        self._authenticate()
        detail = self.client.get(f"/api/v1/components/{component_id}/current-boundary/")
        self.assertEqual(detail.status_code, 200)
        operational_value = detail.json()["calculated_area_ha"]

        research_value = next(
            row["calculated_area_ha"] for row in _component_rows([str(mpa_id)])
            if str(row["spatial_component_id"]) == str(component_id)
        )
        approval_value = ApprovalRequestSerializer(context={"include_geometry": True}).get_target_boundary(
            type("Request", (), {"target_boundary_version": MpaComponentBoundaryVersion.objects.get(pk=version_id)})()
        )["calculated_area_ha"]

        self.assertEqual(public_value, operational_value)
        self.assertEqual(operational_value, float(research_value))
        self.assertEqual(operational_value, approval_value)
        self.assertEqual(round(operational_value, 3), 6.238)
        # The declared area is never substituted.
        self.assertNotEqual(round(operational_value, 3), 6.4)

    def test_single_component_mpa_component_area_equals_whole_mpa_area(self):
        for name in ("real: Lacson Reef Marine Sanctuary", "real: Chicken Island Marine Sanctuary"):
            with self.subTest(name):
                mpa_id = self._mpa(name)
                component_id = self._component(mpa_id, "Sanctuary")
                self._version(component_id, geojson=_geojson(name))
                public = self._public(mpa_id)
                component_area = public["spatial_components"][0]["calculated_area_ha"]
                extent = calculate_current_extents([mpa_id])[str(mpa_id)]
                reference = REFERENCE_BY_NAME[name]["postgisAreaHa"]
                for value in (component_area, public["area_ha"], extent.area_ha):
                    self.assertLessEqual(abs(value - reference), 1e-9 * reference)
                self.assertEqual(round(component_area, 3), round(public["area_ha"], 3))
                self.assertEqual(round(extent.area_ha, 3), round(public["area_ha"], 3))

    def test_public_component_area_follows_the_published_geometry_source(self):
        # Historical fallback: the current version is unverified, so the verified historical geometry is published.
        mpa_id = self._mpa("Fallback")
        component_id = self._component(mpa_id, "Zone")
        historical_id = self._version(
            component_id, wkt=_square(118.70, 9.70, 0.01), status="historical",
            created_at=timezone.now() - timezone.timedelta(days=30),
        )
        self._version(component_id, wkt=_square(118.70, 9.70, 0.02), status="current", verification="unreviewed")
        public = self._public(mpa_id)
        self.assertEqual(
            public["spatial_components"][0]["calculated_area_ha"],
            geometry_area_hectares_or_none(self._stored_geometry(historical_id)),
        )

        # Legacy component geometry (no boundary versions).
        legacy_mpa = self._mpa("Legacy")
        self._component(legacy_mpa, "Legacy zone", legacy_geojson=_geojson("real: Site 4"), verification="verified")
        legacy = self._public(legacy_mpa)
        self.assertEqual(round(legacy["spatial_components"][0]["calculated_area_ha"], 3), 6.238)

    def test_pending_draft_and_rejected_versions_have_their_own_area_but_never_reach_public_output(self):
        mpa_id = self._mpa("Workflow")
        component_id = self._component(mpa_id, "Zone")
        current_id = self._version(component_id, wkt=_square(118.70, 9.70, 0.01))
        pending_id = self._version(component_id, wkt=_square(118.70, 9.70, 0.005), status="pending", verification="unreviewed")
        public = self._public(mpa_id)
        current_area = geometry_area_hectares_or_none(self._stored_geometry(current_id))
        pending_area = geometry_area_hectares_or_none(self._stored_geometry(pending_id))
        self.assertNotEqual(current_area, pending_area)
        self.assertEqual([item["calculated_area_ha"] for item in public["spatial_components"]], [current_area])
        self.assertNotIn(pending_area, [public["area_ha"]])

        self._authenticate()
        pending = self.client.get(f"/api/v1/boundaries/{pending_id}/")
        self.assertEqual(pending.status_code, 200)
        self.assertEqual(pending.json()["calculated_area_ha"], pending_area)

    def test_turtle_bay_multi_component_extent_on_real_geometry(self):
        """Turtle Bay: five top-level siblings (hierarchy as published in production, 2026-12-16), matching its public area 91.517 ha."""
        names = ("real: Site 4", "real: Site 8", "real: Site 1", "real: Site 2 and 3", "real: Proposed Buffer Zone")
        mpa_id = self._mpa("Turtle Bay")
        version_ids = []
        for name in names:
            component_id = self._component(mpa_id, name.removeprefix("real: "))
            version_ids.append(self._version(component_id, geojson=_geojson(name)))

        started = time.perf_counter()
        extent = calculate_current_extents([mpa_id])[str(mpa_id)]
        elapsed = time.perf_counter() - started
        print(f"\n[area-standardization] Turtle Bay (5 real components) extent in {elapsed * 1000:.1f} ms")

        single = calculate_mpa_extent(mpa_id)
        self.assertTrue(extent.complete)
        self.assertEqual(set(extent.boundary_version_ids), set(version_ids))
        self.assertAlmostEqual(extent.area_ha, single.area_ha, places=9)
        self.assertLessEqual(abs(extent.area_ha - 91.51705003982279), 1e-6 * 91.51705003982279)
        self.assertEqual(round(extent.area_ha, 3), 91.517)

        public = self._public(mpa_id)
        self.assertLessEqual(abs(public["area_ha"] - extent.area_ha), 1e-9 * extent.area_ha)
        by_name = {item["name"]: item["calculated_area_ha"] for item in public["spatial_components"]}
        for name in names:
            reference = REFERENCE_BY_NAME[name]["postgisAreaHa"]
            self.assertLessEqual(abs(by_name[name.removeprefix("real: ")] - reference), 1e-9 * reference, name)
        # These five real components are disjoint, so here (only) the union equals the sum of the components; the
        # overlap-counted-once case is test_batched_extent_matches_the_single_mpa_calculation.
        self.assertLessEqual(abs(extent.area_ha - sum(by_name.values())), 1e-9 * extent.area_ha)

    # Public declared areas ------------------------------------------------------------

    def test_public_declared_areas_come_only_from_the_published_records(self):
        """Site 4: calculated 6.238 and declared 6.400 side by side; each declared value from exactly the record published."""
        site4 = self._mpa("Turtle Bay", declared="91.5000")
        current = self._component(site4, "Site 4")
        self._version(current, geojson=_geojson("real: Site 4"), declared="6.4000")
        # A pending revision with another declared value must never surface.
        self._version(current, wkt=_square(118.70, 9.70, 0.01), status="pending", verification="unreviewed", declared="9.9000")
        public = self._public(site4)
        component = public["spatial_components"][0]
        self.assertEqual(round(component["calculated_area_ha"], 3), 6.238)
        self.assertEqual(component["declared_area_ha"], Decimal("6.4000"))
        self.assertEqual(public["declared_area_ha"], Decimal("91.5000"), "the MPA record's own value")

        # Historical fallback: the historical version's own declared value, not the newer unverified current one's.
        fallback = self._mpa("Fallback", declared=None)
        zone = self._component(fallback, "Zone")
        self._version(zone, wkt=_square(118.71, 9.70, 0.01), status="historical", declared="3.2500",
                      created_at=timezone.now() - timezone.timedelta(days=30))
        self._version(zone, wkt=_square(118.71, 9.70, 0.02), verification="unreviewed", declared="7.7500")
        fallback_public = self._public(fallback)
        self.assertEqual(fallback_public["spatial_components"][0]["declared_area_ha"], Decimal("3.2500"))
        self.assertIsNone(fallback_public["declared_area_ha"], "no recorded MPA value: null, never a sum or zero")

        # Legacy geometry has no version and therefore no declared value; components are never summed into the MPA value.
        legacy = self._mpa("Legacy")
        self._component(legacy, "Legacy zone", legacy_geojson=_geojson("real: Site 4"), verification="verified")
        multi = self._mpa("Multi")
        for x, declared in ((118.72, "1.0000"), (118.74, "2.0000")):
            self._version(self._component(multi, f"Part {x}"), wkt=_square(x, 9.70, 0.01), declared=declared)
        self.assertIsNone(self._public(legacy)["spatial_components"][0]["declared_area_ha"])
        self.assertIsNone(self._public(multi)["declared_area_ha"])

        # Serialized as the public endpoint sends it: recorded precision as decimal strings; no admin metadata.
        from apps.api.public_mpa_views import PublicMpaSerializer

        serialized = PublicMpaSerializer(public).data
        self.assertEqual(serialized["declared_area_ha"], "91.5000")
        self.assertEqual(serialized["spatial_components"][0]["declared_area_ha"], "6.4000")
        self.assertNotIn("declared_area_source", json.dumps(serialized))

    # S1 ---------------------------------------------------------------------------

    def test_public_eligibility_and_counts_match_the_pre_change_projection(self):
        """Baseline recorded by running these fixtures through the pre-change projection (HEAD cbaf15e, 2026-12-16): the same
        MPAs, components and whole-MPA areas; the only difference is the additive per-component calculated_area_ha."""
        sq = _square
        published = {}

        def mpa(label, **kwargs):
            mpa_id = self._mpa(f"S1 {label}")
            published[str(mpa_id)] = label
            if kwargs.get("archived"):
                with connection.cursor() as cursor:
                    cursor.execute(
                        "UPDATE mpas SET status = 'archived', archived_at = now(), archive_reason = 'S1' WHERE mpa_id = %s", [mpa_id]
                    )
            if kwargs.get("deleted"):
                with connection.cursor() as cursor:
                    cursor.execute("UPDATE mpas SET deleted_at = now() WHERE mpa_id = %s", [mpa_id])
            return mpa_id

        self._version(self._component(mpa("A current verified"), "A"), wkt=sq(118.70, 9.70, 0.01))
        b = self._component(mpa("B historical fallback"), "B")
        self._version(b, wkt=sq(118.71, 9.70, 0.01), status="historical", created_at=timezone.now() - timezone.timedelta(days=30))
        self._version(b, wkt=sq(118.71, 9.70, 0.02), verification="unreviewed")
        self._version(self._component(mpa("C pending only"), "C"), wkt=sq(118.72, 9.70, 0.01), status="pending", verification="unreviewed")
        self._component(mpa("D legacy"), "D", legacy_geojson=GEOSGeometry(sq(118.73, 9.70, 0.01), srid=4326).json, verification="verified")
        e = mpa("E multi")
        e1, e2 = self._component(e, "E1"), self._component(e, "E2")
        self._version(e1, wkt=sq(118.74, 9.70, 0.02))
        self._version(e2, wkt=sq(118.75, 9.70, 0.02))
        self._version(self._component(e, "E child", parent_id=e1), wkt=sq(118.741, 9.701, 0.005))
        self._version(self._component(e, "E pending child", parent_id=e1), wkt=sq(118.742, 9.702, 0.004), status="pending", verification="unreviewed")
        self._version(self._component(e, "E retired", status="retired"), wkt=sq(118.90, 9.90, 0.02))
        self._version(self._component(mpa("F archived", archived=True), "F"), wkt=sq(118.76, 9.70, 0.01))
        self._version(self._component(mpa("G deleted", deleted=True), "G"), wkt=sq(118.77, 9.70, 0.01))
        self._version(self._component(mpa("H rejected"), "H"), wkt=sq(118.78, 9.70, 0.01), status="rejected", verification="unreviewed")
        self._version(self._component(mpa("I draft"), "I"), wkt=sq(118.79, 9.70, 0.01), status="draft", verification="unreviewed")
        j = mpa("J mixed")
        self._version(self._component(j, "J1"), wkt=sq(118.80, 9.70, 0.01))
        self._component(j, "J2 no boundary")

        projected = {
            published[item["id"]]: item for item in list_public_mpa_projections() if item["id"] in published
        }
        self.assertEqual(sorted(projected), ["A current verified", "B historical fallback", "D legacy", "E multi"])
        self.assertEqual(sum(len(item["spatial_components"]) for item in projected.values()), 6)
        self.assertEqual(
            sorted(component["name"] for component in projected["E multi"]["spatial_components"]), ["E child", "E1", "E2"]
        )
        for label, baseline in (("A current verified", 121.375316468), ("B historical fallback", 121.375316468),
                                ("D legacy", 121.375316468), ("E multi", 728.241307371)):
            self.assertAlmostEqual(projected[label]["area_ha"], baseline, places=8, msg=label)
        for item in projected.values():
            for component in item["spatial_components"]:
                self.assertEqual(
                    set(component),
                    {"id", "name", "component_type", "parent_component_id", "display_order", "geometry", "calculated_area_ha", "declared_area_ha"},
                )

    # A9 ---------------------------------------------------------------------------

    def test_an_admin_boundary_edit_is_measured_on_the_new_saved_geometry(self):
        """Edit through the Admin apply workflow, then re-read: every value follows the version and geometry it describes."""
        from apps.domain.models import Role, User

        now = timezone.now()
        admin = User.objects.create(
            user_id=uuid.uuid4(), role=Role.objects.get(role_code="admin"),
            email=f"area-admin-{uuid.uuid4().hex}@example.invalid", display_name="area-admin",
            status="active", created_at=now, updated_at=now,
        )
        from apps.api.tests import _session_access_token

        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {_session_access_token(admin)}")
        mpa_id = self._mpa("Edited")
        component_id = self._component(mpa_id, "Zone")
        old_version = self._version(component_id, wkt=_square(118.70, 9.70, 0.01))
        old_area = geometry_area_hectares_or_none(self._stored_geometry(old_version))

        new_geometry = {"type": "MultiPolygon", "coordinates": [[[[118.70, 9.70], [118.715, 9.70], [118.715, 9.712], [118.70, 9.712], [118.70, 9.70]]]]}
        applied = self.client.post(
            f"/api/v1/components/{component_id}/boundaries/apply/", {"geometry": new_geometry}, format="json"
        )
        self.assertEqual(applied.status_code, 201, applied.content)
        new_version = applied.json()["boundary_version_id"]
        new_area = geometry_area_hectares_or_none(self._stored_geometry(new_version))
        self.assertNotAlmostEqual(new_area, old_area, places=3)
        self.assertEqual(applied.json()["calculated_area_ha"], new_area)

        current = self.client.get(f"/api/v1/components/{component_id}/current-boundary/").json()
        self.assertEqual(current["boundary_version_id"], new_version)
        self.assertEqual(current["calculated_area_ha"], new_area)
        previous = self.client.get(f"/api/v1/boundaries/{old_version}/").json()
        self.assertNotEqual(previous["status"], "current")
        self.assertEqual(previous["calculated_area_ha"], old_area, "the earlier version keeps its own measurement")

        extent = self.client.get(f"/api/v1/mpas/{mpa_id}/").json()["calculated_extent"]
        self.assertEqual(extent["boundary_version_ids"], [new_version], "the extent names the version it measured")
        self.assertLessEqual(abs(extent["area_ha"] - new_area), 1e-9 * new_area)

    # A4 ---------------------------------------------------------------------------

    def test_batched_extent_matches_the_single_mpa_calculation(self):
        overlapping = self._mpa("Overlapping")
        a = self._component(overlapping, "A")
        b = self._component(overlapping, "B")
        version_a = self._version(a, wkt=_square(118.70, 9.70, 0.02))
        version_b = self._version(b, wkt=_square(118.71, 9.70, 0.02))
        child = self._component(overlapping, "Child", parent_id=a)
        self._version(child, wkt=_square(118.701, 9.701, 0.005))
        retired = self._component(overlapping, "Retired", status="retired")
        self._version(retired, wkt=_square(118.90, 9.90, 0.02))

        disjoint = self._mpa("Disjoint")
        c = self._component(disjoint, "C")
        d = self._component(disjoint, "D")
        version_c = self._version(c, wkt=_square(118.70, 9.70, 0.01))
        version_d = self._version(d, wkt=_square(118.80, 9.70, 0.01))

        missing = self._mpa("Missing current")
        self._component(missing, "No boundary")
        empty = self._mpa("No components")

        extents = calculate_current_extents([overlapping, disjoint, missing, empty])

        single = calculate_mpa_extent(overlapping)
        self.assertTrue(extents[str(overlapping)].complete)
        self.assertAlmostEqual(extents[str(overlapping)].area_ha, single.area_ha, places=9)
        self.assertEqual(set(extents[str(overlapping)].boundary_version_ids), {version_a, version_b})
        sum_ab = sum(geometry_area_hectares_or_none(self._stored_geometry(v)) for v in (version_a, version_b))
        self.assertLess(extents[str(overlapping)].area_ha, sum_ab)  # overlap counted once; child and retired excluded

        sum_cd = sum(geometry_area_hectares_or_none(self._stored_geometry(v)) for v in (version_c, version_d))
        self.assertLessEqual(abs(extents[str(disjoint)].area_ha - sum_cd), 1e-9 * sum_cd)

        self.assertFalse(extents[str(missing)].complete)
        self.assertIsNone(extents[str(missing)].area_ha)
        self.assertEqual(calculate_mpa_extent(missing).complete, False)

        self.assertEqual(extents[str(empty)].as_dict(), {"area_ha": 0.0, "complete": True, "boundary_version_ids": []})

    # Query count and performance ----------------------------------------------------

    def _populate(self, count):
        ids = []
        for index in range(count):
            mpa_id = self._mpa(f"Bulk {index}")
            for part in range(3):
                component = self._component(mpa_id, f"Part {part}")
                self._version(component, wkt=_square(118.0 + index * 0.1 + part * 0.03, 9.5, 0.02))
            ids.append(mpa_id)
        return ids

    def test_batched_extent_is_one_statement_regardless_of_the_number_of_mpas(self):
        ids = self._populate(30)

        def spatial_statements(mpa_ids):
            with CaptureQueriesContext(connection) as captured:
                calculate_current_extents(mpa_ids)
            return [q["sql"] for q in captured.captured_queries if "mpa_spatial_components" in q["sql"]]

        self.assertEqual(len(spatial_statements(ids[:1])), 1)
        self.assertEqual(len(spatial_statements(ids)), 1)

        started = time.perf_counter()
        calculate_current_extents(ids)
        elapsed = time.perf_counter() - started
        print(f"\n[area-standardization] calculate_current_extents: 30 MPAs x 3 components in {elapsed * 1000:.1f} ms")
        self.assertLess(elapsed, 2.0)

    def test_mpa_list_adds_no_per_mpa_queries(self):
        self._populate(2)
        self._authenticate()

        def list_queries(page_size):
            with CaptureQueriesContext(connection) as captured:
                response = self.client.get(f"/api/v1/mpas/?page_size={page_size}")
            self.assertEqual(response.status_code, 200)
            return response, len(captured.captured_queries)

        small, small_count = list_queries(1)
        self._populate(8)
        large, large_count = list_queries(100)
        self.assertGreater(len(large.json()["results"]), len(small.json()["results"]))
        self.assertEqual(small_count, large_count)
        for item in large.json()["results"]:
            self.assertIn("calculated_extent", item)

    # Endpoints ------------------------------------------------------------------------

    def test_mpa_list_and_detail_carry_the_current_extent_and_the_versions_it_measured(self):
        mpa_id = self._mpa("Endpoint")
        component_id = self._component(mpa_id, "Zone")
        version_id = self._version(component_id, geojson=_geojson("real: Chicken Island Marine Sanctuary"))
        self._authenticate()
        detail = self.client.get(f"/api/v1/mpas/{mpa_id}/")
        self.assertEqual(detail.status_code, 200)
        extent = detail.json()["calculated_extent"]
        self.assertEqual(extent["boundary_version_ids"], [str(version_id)])
        self.assertTrue(extent["complete"])
        self.assertEqual(round(extent["area_ha"], 3), 125.615)
        listed = self.client.get("/api/v1/mpas/?page_size=100&search=Endpoint")
        item = next(row for row in listed.json()["results"] if row["id"] == str(mpa_id))
        self.assertEqual(item["calculated_extent"], extent)

    # S2 -----------------------------------------------------------------------------------

    def test_operational_area_fields_still_require_authentication(self):
        mpa_id = self._mpa("Access")
        component_id = self._component(mpa_id, "Zone")
        self._version(component_id, wkt=_square(118.70, 9.70, 0.01))
        anonymous = APIClient()
        self.assertEqual(anonymous.get("/api/v1/mpas/").status_code, 401)
        self.assertEqual(anonymous.get(f"/api/v1/mpas/{mpa_id}/").status_code, 401)
        self.assertEqual(anonymous.get(f"/api/v1/components/{component_id}/current-boundary/").status_code, 401)
