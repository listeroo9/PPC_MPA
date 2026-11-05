import os
import unittest
import uuid
from decimal import Decimal

from django.contrib.gis.geos import GEOSGeometry
from django.db import connection, transaction
from django.test import TestCase
from django.utils import timezone

from apps.domain.models import (
    MpaComponentBoundaryVersion,
    MpaSpatialComponent,
    Ordinance,
)
from apps.domain.services.errors import SpatialValidationError, ValidationResult
from apps.domain.services.legal import validate_ordinance_relationship
from apps.domain.services.lifecycle import (
    validate_boundary_promotion_candidate,
    validate_boundary_transition,
    validate_boundary_verification,
    validate_component_parent_assignment,
    validate_component_transition,
)
from apps.domain.services.publication import resolve_public_boundary
from apps.domain.services.scope import (
    validate_component_ordinance_context,
    validate_rule_scope,
    validate_same_mpa_component,
    validate_spatial_source_context,
)
from apps.domain.services.spatial import (
    CONTAINMENT_TOLERANCE_HECTARES,
    calculate_geometry_area_hectares,
    calculate_mpa_extent,
    find_component_overlap_warnings,
    validate_child_revision,
    validate_boundary_geometry,
    validate_boundary_revision,
    validate_child_containment,
    validate_parent_revision,
)


def geometry(wkt, srid=4326):
    return GEOSGeometry(wkt, srid=srid)


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class DomainServiceGeometryTests(unittest.TestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def test_domain_validation_result_and_exception_are_structured(self):
        result = ValidationResult()
        result.add_error("invalid", "A useful error.", field="geometry")
        result.add_warning("overlap", "Overlap is not blocking.")

        self.assertFalse(result.valid)
        self.assertEqual(result.errors[0].details, {"field": "geometry"})
        with self.assertRaises(SpatialValidationError) as raised:
            result.raise_if_invalid(SpatialValidationError)
        self.assertEqual(raised.exception.result, result)

    def test_boundary_validation_requires_valid_multipolygon_srid_and_ranges(self):
        valid = geometry(
            "MULTIPOLYGON(((118 9, 118.01 9, 118.01 9.01, 118 9.01, 118 9)))"
        )
        self.assertTrue(validate_boundary_geometry(valid).valid)
        self.assertIn(
            "geometry_type_invalid",
            {issue.code for issue in validate_boundary_geometry(
                geometry("POLYGON((118 9, 118.01 9, 118 9.01, 118 9))")
            ).errors},
        )
        self.assertIn(
            "geometry_empty",
            {issue.code for issue in validate_boundary_geometry(
                geometry("MULTIPOLYGON EMPTY")
            ).errors},
        )
        self.assertIn(
            "geometry_srid_invalid",
            {issue.code for issue in validate_boundary_geometry(
                geometry("MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))", srid=3857)
            ).errors},
        )
        self.assertIn(
            "coordinates_out_of_range",
            {issue.code for issue in validate_boundary_geometry(
                geometry("MULTIPOLYGON(((181 0, 182 0, 182 1, 181 1, 181 0)))")
            ).errors},
        )

    def test_postgis_rejects_self_intersection_and_preserves_holes_and_parts(self):
        invalid = geometry(
            "MULTIPOLYGON(((0 0, 1 1, 1 0, 0 1, 0 0)))"
        )
        result = validate_boundary_geometry(invalid)
        self.assertIn("geometry_invalid", {issue.code for issue in result.errors})
        self.assertIn("reason", result.errors[0].details)

        with_hole = geometry(
            "MULTIPOLYGON(((0 0, 4 0, 4 4, 0 4, 0 0), "
            "(1 1, 1 2, 2 2, 2 1, 1 1)))"
        )
        multipart = geometry(
            "MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)), "
            "((2 2, 3 2, 3 3, 2 3, 2 2)))"
        )
        self.assertTrue(validate_boundary_geometry(with_hole).valid)
        self.assertTrue(validate_boundary_geometry(multipart).valid)
        self.assertEqual(with_hole[0].num_interior_rings, 1)
        self.assertEqual(multipart.num_geom, 2)

    def test_boundary_transition_and_verification_rules_are_separate(self):
        self.assertTrue(
            validate_boundary_transition(
                "draft", "pending", actor_role_code="staff"
            ).valid
        )
        self.assertTrue(
            validate_boundary_transition(
                "draft", "current", actor_role_code="admin"
            ).valid
        )
        self.assertFalse(
            validate_boundary_transition(
                "draft", "current", actor_role_code="staff"
            ).valid
        )
        self.assertFalse(
            validate_boundary_transition(
                "pending", "current", actor_role_code="admin"
            ).valid
        )
        self.assertFalse(
            validate_boundary_transition(
                "pending", "current", approved=True, actor_role_code="staff"
            ).valid
        )
        self.assertTrue(
            validate_boundary_transition(
                "pending", "current", approved=True, actor_role_code="admin"
            ).valid
        )
        self.assertTrue(
            validate_boundary_transition(
                "current", "historical", actor_role_code="admin"
            ).valid
        )
        self.assertFalse(
            validate_boundary_transition(
                "pending", "rejected", actor_role_code="staff"
            ).valid
        )
        self.assertTrue(
            validate_boundary_transition(
                "pending", "rejected", actor_role_code="admin"
            ).valid
        )
        self.assertFalse(validate_boundary_transition("historical", "current").valid)

        boundary = type(
            "Boundary",
            (),
            {
                "verification_status": "unreviewed",
                "geometry": geometry(
                    "MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))"
                ),
            },
        )()
        self.assertFalse(
            validate_boundary_verification(
                boundary,
                "verified",
                actor_role_code="admin",
            ).valid
        )
        self.assertTrue(
            validate_boundary_verification(
                boundary,
                "verified",
                reviewer_id=uuid.uuid4(),
                reviewed_at=timezone.now(),
                actor_role_code="admin",
            ).valid
        )
        self.assertFalse(
            validate_boundary_verification(
                boundary,
                "verified",
                reviewer_id=uuid.uuid4(),
                reviewed_at=timezone.now(),
                actor_role_code="staff",
            ).valid
        )
        self.assertFalse(
            validate_boundary_verification(
                boundary,
                "rejected",
                reviewer_id=uuid.uuid4(),
                reviewed_at=timezone.now(),
                actor_role_code="staff",
            ).valid
        )
        boundary.verification_status = "rejected"
        self.assertIn(
            "verification_transition_not_allowed",
            {
                issue.code
                for issue in validate_boundary_verification(
                    boundary,
                    "verified",
                    reviewer_id=uuid.uuid4(),
                    reviewed_at=timezone.now(),
                    actor_role_code="admin",
                ).errors
            },
        )
        self.assertTrue(
            validate_boundary_verification(
                boundary,
                None,
            ).valid
        )


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class DomainServicePostGISTests(TestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.mpa_id, self.other_mpa_id = [uuid.uuid4() for _ in range(2)]
        self.ordinance_id, self.other_ordinance_id = [uuid.uuid4() for _ in range(2)]
        self.component_ids = []
        self._create_base_records()

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def _create_base_records(self):
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type) "
                "VALUES (%s, 'Service Test MPA', 'marine sanctuary'), "
                "(%s, 'Other Service MPA', 'marine reserve')",
                [self.mpa_id, self.other_mpa_id],
            )
            cursor.execute(
                "INSERT INTO ordinances "
                "(ordinance_id, ordinance_number, title, issuing_body) "
                "VALUES (%s, 'SVC-1', 'Service Ordinance', 'Test Council'), "
                "(%s, 'SVC-2', 'Other Ordinance', 'Other Council')",
                [self.ordinance_id, self.other_ordinance_id],
            )
            cursor.execute(
                "INSERT INTO ordinance_mpas (ordinance_id, mpa_id) VALUES (%s, %s)",
                [self.ordinance_id, self.mpa_id],
            )

    def _component(
        self,
        *,
        name,
        mpa_id=None,
        parent_id=None,
        status="active",
        boundary_wkt=None,
        boundary_status="current",
        verification_status="verified",
        component_verification="unreviewed",
        created_at=None,
    ):
        component_id = uuid.uuid4()
        self.component_ids.append(component_id)
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components "
                "(spatial_component_id, mpa_id, parent_component_id, name, "
                "component_type, status, retired_at, verification_status) "
                "VALUES (%s, %s, %s, %s, 'zone', %s, %s, %s)",
                [
                    component_id,
                    mpa_id or self.mpa_id,
                    parent_id,
                    name,
                    status,
                    timezone.now() if status == "retired" else None,
                    component_verification,
                ],
            )
            if boundary_wkt is not None:
                cursor.execute(
                    "INSERT INTO mpa_component_boundary_versions "
                    "(boundary_version_id, spatial_component_id, geometry, "
                    "status, verification_status, created_at) "
                    "VALUES (%s, %s, ST_GeomFromText(%s, 4326), %s, %s, %s)",
                    [
                        uuid.uuid4(),
                        component_id,
                        boundary_wkt,
                        boundary_status,
                        verification_status,
                        created_at or timezone.now(),
                    ],
                )
        return MpaSpatialComponent.objects.get(pk=component_id)

    def test_area_uses_geography_and_mpa_extent_unions_top_level_only(self):
        first = self._component(
            name="Top level A",
            boundary_wkt="MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))",
        )
        second = self._component(
            name="Top level B",
            boundary_wkt="MULTIPOLYGON(((0.5 0, 1.5 0, 1.5 1, 0.5 1, 0.5 0)))",
        )
        self._component(
            name="Contained child",
            parent_id=first.spatial_component_id,
            boundary_wkt="MULTIPOLYGON(((0.2 0.2, 0.3 0.2, 0.3 0.3, 0.2 0.3, 0.2 0.2)))",
        )

        area_a = calculate_geometry_area_hectares(
            first.boundary_versions.get().geometry
        )
        area_b = calculate_geometry_area_hectares(
            second.boundary_versions.get().geometry
        )
        extent_without_child = calculate_mpa_extent(self.mpa_id)
        self._component(
            name="Disjoint child",
            parent_id=first.spatial_component_id,
            boundary_wkt="MULTIPOLYGON(((2 0, 3 0, 3 1, 2 1, 2 0)))",
        )
        first_version = first.boundary_versions.get()
        second_version = second.boundary_versions.get()
        MpaComponentBoundaryVersion.objects.filter(pk=first_version.pk).update(
            declared_area_ha=Decimal("123.4567")
        )
        MpaComponentBoundaryVersion.objects.filter(pk=second_version.pk).update(
            declared_area_ha=Decimal("234.5678")
        )
        extent = calculate_mpa_extent(self.mpa_id)

        self.assertTrue(extent.complete)
        self.assertIsNotNone(extent.area_ha)
        self.assertAlmostEqual(extent.area_ha, extent_without_child.area_ha)
        self.assertLess(extent.area_ha, area_a + area_b)
        self.assertGreater(extent.area_ha, max(area_a, area_b))
        self.assertEqual(
            {warning["code"] for warning in extent.warnings},
            {"component_overlap"},
        )
        self.assertGreater(area_a, 1_200_000)
        self.assertLess(area_a, 1_240_000)
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.get(pk=first_version.pk).declared_area_ha,
            Decimal("123.4567"),
        )
        self.assertEqual(
            MpaComponentBoundaryVersion.objects.get(pk=second_version.pk).declared_area_ha,
            Decimal("234.5678"),
        )

    def test_extent_is_incomplete_for_missing_or_invalid_active_top_level(self):
        empty_result = calculate_mpa_extent(self.mpa_id)
        self.assertTrue(empty_result.complete)
        self.assertEqual(empty_result.area_ha, 0.0)

        missing = self._component(name="No current boundary")
        result = calculate_mpa_extent(self.mpa_id)
        self.assertFalse(result.complete)
        self.assertIsNone(result.area_ha)
        self.assertIn(missing.spatial_component_id, result.missing_component_ids)

        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions "
                "(boundary_version_id, spatial_component_id, geometry, status) "
                "VALUES (%s, %s, "
                "ST_GeomFromText('MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))', 4326), "
                "'current')",
                [uuid.uuid4(), missing.spatial_component_id],
            )
        result = calculate_mpa_extent(self.mpa_id)
        self.assertTrue(result.complete)
        actual_area = calculate_geometry_area_hectares(
            MpaComponentBoundaryVersion.objects.get(
                spatial_component=missing
            ).geometry
        )
        self.assertAlmostEqual(result.area_ha, actual_area)

    def test_containment_allows_boundary_touch_and_area_tolerance_only(self):
        parent = geometry(
            "MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))"
        )
        inside = geometry(
            "MULTIPOLYGON(((0.2 0.2, 0.8 0.2, 0.8 0.8, 0.2 0.8, 0.2 0.2)))"
        )
        touching = geometry(
            "MULTIPOLYGON(((0.8 0.2, 1 0.2, 1 0.8, 0.8 0.8, 0.8 0.2)))"
        )
        tiny_outside = geometry(
            "MULTIPOLYGON(((0.9999999 0.1, 1.0000001 0.1, "
            "1.0000001 0.1001, 0.9999999 0.1001, 0.9999999 0.1)))"
        )
        outside = geometry(
            "MULTIPOLYGON(((0.999 0.1, 1.01 0.1, 1.01 0.2, "
            "0.999 0.2, 0.999 0.1)))"
        )
        self.assertTrue(validate_child_containment(inside, parent).valid)
        self.assertTrue(validate_child_containment(touching, parent).valid)
        tiny_result = validate_child_containment(tiny_outside, parent)
        self.assertTrue(tiny_result.valid)
        self.assertLessEqual(
            tiny_result.metrics["outside_area_ha"],
            CONTAINMENT_TOLERANCE_HECTARES,
        )
        self.assertFalse(validate_child_containment(outside, parent).valid)

    def test_overlap_warnings_are_nonblocking_and_duplicates_are_identified(self):
        self._component(
            name="Overlap A",
            boundary_wkt="MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))",
        )
        self._component(
            name="Overlap B",
            boundary_wkt="MULTIPOLYGON(((0.5 0, 1.5 0, 1.5 1, 0.5 1, 0.5 0)))",
        )
        duplicate = self._component(
            name="Duplicate A",
            boundary_wkt="MULTIPOLYGON(((2 0, 3 0, 3 1, 2 1, 2 0)))",
        )
        self._component(
            name="Duplicate B",
            boundary_wkt="MULTIPOLYGON(((2 0, 3 0, 3 1, 2 1, 2 0)))",
        )

        warnings = find_component_overlap_warnings(self.mpa_id)

        self.assertEqual(len(warnings), 2)
        self.assertEqual(
            {warning["code"] for warning in warnings},
            {"component_overlap", "duplicate_geometry"},
        )
        self.assertEqual(duplicate.status, "active")

    def test_parent_revision_checks_active_direct_children_not_retired_children(self):
        parent = self._component(
            name="Parent",
            boundary_wkt="MULTIPOLYGON(((0 0, 2 0, 2 2, 0 2, 0 0)))",
        )
        active_child = self._component(
            name="Active child",
            parent_id=parent.spatial_component_id,
            boundary_wkt="MULTIPOLYGON(((1 1, 1.5 1, 1.5 1.5, 1 1.5, 1 1)))",
        )
        retired_child = self._component(
            name="Retired child",
            parent_id=parent.spatial_component_id,
            status="retired",
            boundary_wkt="MULTIPOLYGON(((1.6 1.6, 1.8 1.6, 1.8 1.8, 1.6 1.8, 1.6 1.6)))",
        )
        proposed = geometry(
            "MULTIPOLYGON(((0 0, 1.2 0, 1.2 2, 0 2, 0 0)))"
        )

        result = validate_parent_revision(parent, proposed)

        self.assertFalse(result.valid)
        issue = next(issue for issue in result.errors if issue.code == "parent_revision_excludes_child")
        self.assertEqual(issue.details["child_component_id"], str(active_child.pk))
        self.assertNotEqual(issue.details["child_component_id"], str(retired_child.pk))

    def test_missing_current_boundary_prevents_complete_extent_and_parent_revision(self):
        parent = self._component(name="Parent without current")
        child = self._component(
            name="Child with current",
            parent_id=parent.spatial_component_id,
            boundary_wkt="MULTIPOLYGON(((0 0, 0.1 0, 0.1 0.1, 0 0.1, 0 0)))",
        )
        result = validate_child_revision(child, child.boundary_versions.get().geometry)
        self.assertIn(
            "parent_current_boundary_missing",
            {issue.code for issue in result.errors},
        )
        parent_proposal = validate_parent_revision(
            parent,
            geometry("MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))"),
        )
        self.assertTrue(parent_proposal.valid)

    def test_boundary_revision_rejects_retired_component_and_checks_ordinance_scope(self):
        component = self._component(
            name="Active component",
            boundary_wkt="MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))",
        )
        good_geometry = geometry(
            "MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))"
        )
        valid = validate_boundary_revision(
            component,
            good_geometry,
            revision_ordinance=type(
                "OrdinanceReference", (), {"ordinance_id": self.ordinance_id}
            )(),
        )
        self.assertTrue(valid.valid)

        wrong_ordinance = type(
            "OrdinanceReference",
            (),
            {"ordinance_id": self.other_ordinance_id},
        )()
        invalid = validate_boundary_revision(
            component, good_geometry, revision_ordinance=wrong_ordinance
        )
        self.assertIn(
            "ordinance_mpa_association_missing",
            {issue.code for issue in invalid.errors},
        )

        retired = self._component(
            name="Retired component",
            status="retired",
        )
        retired_result = validate_boundary_revision(retired, good_geometry)
        self.assertIn(
            "component_not_active",
            {issue.code for issue in retired_result.errors},
        )

    def test_component_retirement_reactivation_and_cycle_validation(self):
        parent = self._component(name="Parent")
        child = self._component(
            name="Child",
            parent_id=parent.spatial_component_id,
            boundary_wkt="MULTIPOLYGON(((0 0, 0.2 0, 0.2 0.2, 0 0.2, 0 0)))",
        )
        self.assertIn(
            "active_children_prevent_retirement",
            {
                issue.code
                for issue in validate_component_transition(parent, "retired").errors
            },
        )
        MpaSpatialComponent.objects.filter(pk=child.pk).update(
            status="retired",
            retired_at=timezone.now(),
        )
        child.status = "retired"
        self.assertTrue(validate_component_transition(parent, "retired").valid)

        retired_parent = self._component(name="Retired parent", status="retired")
        child.parent_component_id = retired_parent.spatial_component_id
        child.status = "retired"
        self.assertIn(
            "parent_component_inactive",
            {
                issue.code
                for issue in validate_component_transition(child, "active").errors
            },
        )

        grandchild = self._component(
            name="Grandchild",
            parent_id=child.spatial_component_id,
        )
        self.assertIn(
            "component_self_parent",
            {
                issue.code
                for issue in validate_component_parent_assignment(
                    component_id=child.pk,
                    proposed_parent_id=child.pk,
                    mpa_id=self.mpa_id,
                ).errors
            },
        )
        self.assertIn(
            "component_hierarchy_cycle",
            {
                issue.code
                for issue in validate_component_parent_assignment(
                    component_id=child.pk,
                    proposed_parent_id=grandchild.pk,
                    mpa_id=self.mpa_id,
                ).errors
            },
        )
        self.assertIn(
            "component_hierarchy_cycle",
            {
                issue.code
                for issue in validate_component_parent_assignment(
                    component_id=parent.pk,
                    proposed_parent_id=child.pk,
                    mpa_id=self.mpa_id,
                ).errors
            },
        )
        self.assertIn(
            "component_hierarchy_cycle",
            {
                issue.code
                for issue in validate_component_parent_assignment(
                    component_id=parent.pk,
                    proposed_parent_id=grandchild.pk,
                    mpa_id=self.mpa_id,
                ).errors
            },
        )
        other_parent = self._component(
            name="Other MPA parent",
            mpa_id=self.other_mpa_id,
        )
        self.assertIn(
            "parent_mpa_mismatch",
            {
                issue.code
                for issue in validate_component_parent_assignment(
                    component_id=child.pk,
                    proposed_parent_id=other_parent.pk,
                    mpa_id=self.mpa_id,
                ).errors
            },
        )

    def test_scope_and_legal_relationship_validation_use_mpa_associations(self):
        component = self._component(
            name="Scoped component",
            boundary_wkt="MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))",
        )
        ordinance = type(
            "OrdinanceReference", (), {"ordinance_id": self.ordinance_id}
        )()
        self.assertTrue(validate_rule_scope(ordinance).valid)
        self.assertTrue(
            validate_rule_scope(
                ordinance, component=component
            ).valid
        )
        self.assertTrue(
            validate_component_ordinance_context(component, ordinance).valid
        )
        self.assertTrue(
            validate_spatial_source_context(
                ordinance=ordinance,
                component=component,
                boundary_version=component.boundary_versions.get(),
            ).valid
        )
        self.assertTrue(validate_same_mpa_component(component, self.mpa_id).valid)

        unrelated = self._component(
            name="Unrelated component",
            mpa_id=self.other_mpa_id,
        )
        scoped = validate_rule_scope(ordinance, component=unrelated)
        self.assertFalse(scoped.valid)
        self.assertEqual(scoped.metrics["scope_type"], "component")
        self.assertFalse(
            validate_same_mpa_component(unrelated, self.mpa_id).valid
        )
        retired_component = self._component(
            name="Retired scoped component",
            status="retired",
        )
        retired_scope = validate_rule_scope(ordinance, component=retired_component)
        self.assertTrue(retired_scope.valid)
        self.assertEqual(retired_scope.warnings[0].code, "retired_component_scope")
        self.assertEqual(retired_scope.metrics["scope_type"], "component")

        other_ordinance = type(
            "OrdinanceReference", (), {"ordinance_id": self.other_ordinance_id}
        )()
        legal_context = validate_ordinance_relationship(
            ordinance, other_ordinance, "amends"
        )
        self.assertTrue(legal_context.valid)
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO ordinance_mpas (ordinance_id, mpa_id) VALUES (%s, %s)",
                [self.other_ordinance_id, self.other_mpa_id],
            )
        legal_context = validate_ordinance_relationship(
            ordinance, other_ordinance, "replaces"
        )
        self.assertIn(
            "ordinance_relationship_mpa_mismatch",
            {issue.code for issue in legal_context.errors},
        )
        reference_context = validate_ordinance_relationship(
            ordinance, other_ordinance, "references"
        )
        self.assertIn(
            "ordinance_relationship_mpa_mismatch",
            {issue.code for issue in reference_context.errors},
        )
        self.assertIn(
            "ordinance_relationship_self_reference",
            {
                issue.code
                for issue in validate_ordinance_relationship(
                    ordinance, ordinance, "amends"
                ).errors
            },
        )
        self.assertIn(
            "ordinance_relationship_type_invalid",
            {
                issue.code
                for issue in validate_ordinance_relationship(
                    ordinance, other_ordinance, "unknown"
                ).errors
            },
        )

    def test_relationship_graph_rejects_cycles_and_duplicates_but_allows_reference_cycles(self):
        node_c_id, node_d_id, node_e_id, node_f_id = [
            uuid.uuid4() for _ in range(4)
        ]
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO ordinances "
                "(ordinance_id, ordinance_number, title, issuing_body) "
                "VALUES (%s, 'SVC-3', 'Third Ordinance', 'Test Council'), "
                "(%s, 'SVC-4', 'Fourth Ordinance', 'Test Council'), "
                "(%s, 'SVC-5', 'Fifth Ordinance', 'Test Council'), "
                "(%s, 'SVC-6', 'Sixth Ordinance', 'Test Council')",
                [node_c_id, node_d_id, node_e_id, node_f_id],
            )
            cursor.execute(
                "INSERT INTO ordinance_relationships "
                "(relationship_id, source_ordinance_id, target_ordinance_id, "
                "relationship_type, verification_status, created_at) "
                "VALUES (%s, %s, %s, 'amends', 'unreviewed', %s), "
                "(%s, %s, %s, 'replaces', 'unreviewed', %s)",
                [
                    uuid.uuid4(),
                    self.ordinance_id,
                    self.other_ordinance_id,
                    timezone.now(),
                    uuid.uuid4(),
                    self.other_ordinance_id,
                    node_c_id,
                    timezone.now(),
                ],
            )

        source = Ordinance.objects.get(ordinance_id=node_c_id)
        base = Ordinance.objects.get(ordinance_id=self.ordinance_id)
        cycle = validate_ordinance_relationship(
            source, base, "repeals"
        )
        self.assertIn(
            "ordinance_relationship_cycle",
            {issue.code for issue in cycle.errors},
        )

        first = Ordinance.objects.get(ordinance_id=self.ordinance_id)
        second = Ordinance.objects.get(ordinance_id=self.other_ordinance_id)
        duplicate = validate_ordinance_relationship(first, second, "amends")
        self.assertIn(
            "ordinance_relationship_duplicate",
            {issue.code for issue in duplicate.errors},
        )

        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO ordinance_relationships "
                "(relationship_id, source_ordinance_id, target_ordinance_id, "
                "relationship_type, verification_status, created_at) "
                "VALUES (%s, %s, %s, 'amends', 'unreviewed', %s)",
                [uuid.uuid4(), node_e_id, node_f_id, timezone.now()],
            )
        two_node_cycle = validate_ordinance_relationship(
            Ordinance.objects.get(ordinance_id=node_f_id),
            Ordinance.objects.get(ordinance_id=node_e_id),
            "replaces",
        )
        self.assertIn(
            "ordinance_relationship_cycle",
            {issue.code for issue in two_node_cycle.errors},
        )

        terminal_target = validate_ordinance_relationship(
            Ordinance.objects.get(ordinance_id=node_d_id),
            Ordinance.objects.get(ordinance_id=node_c_id),
            "repeals",
        )
        self.assertIn(
            "ordinance_relationship_target_terminal",
            {issue.code for issue in terminal_target.errors},
        )

        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO ordinance_relationships "
                "(relationship_id, source_ordinance_id, target_ordinance_id, "
                "relationship_type, verification_status, created_at) "
                "VALUES (%s, %s, %s, 'references', 'unreviewed', %s)",
                [uuid.uuid4(), node_c_id, node_d_id, timezone.now()],
            )
        reference_cycle = validate_ordinance_relationship(
            Ordinance.objects.get(ordinance_id=node_d_id),
            Ordinance.objects.get(ordinance_id=node_c_id),
            "references",
        )
        self.assertTrue(reference_cycle.valid, reference_cycle.errors)

    def test_publication_requires_eligible_version_and_falls_back_to_history(self):
        component = self._component(
            name="Publication component",
            boundary_wkt="MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))",
            verification_status="unreviewed",
        )
        historical_geometry = "MULTIPOLYGON(((2 0, 3 0, 3 1, 2 1, 2 0)))"
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions "
                "(boundary_version_id, spatial_component_id, geometry, status, "
                "verification_status, created_at) "
                "VALUES (%s, %s, ST_GeomFromText(%s, 4326), 'historical', "
                "'verified', %s)",
                [
                    uuid.uuid4(),
                    component.pk,
                    historical_geometry,
                    timezone.now() - timezone.timedelta(days=1),
                ],
            )
        component = MpaSpatialComponent.objects.select_related("mpa").get(pk=component.pk)
        resolution = resolve_public_boundary(component)
        self.assertTrue(resolution.eligible)
        self.assertEqual(resolution.source, "historical_fallback")

        with connection.cursor() as cursor:
            cursor.execute(
                "UPDATE mpa_component_boundary_versions "
                "SET verification_status = NULL WHERE spatial_component_id = %s "
                "AND status = 'historical'",
                [component.pk],
            )
        component = MpaSpatialComponent.objects.select_related("mpa").get(pk=component.pk)
        legacy_unknown = resolve_public_boundary(component)
        self.assertTrue(legacy_unknown.eligible)
        self.assertEqual(legacy_unknown.verification_state, "legacy_unknown")

        with connection.cursor() as cursor:
            cursor.execute(
                "UPDATE mpa_component_boundary_versions "
                "SET verification_status = 'unreviewed' WHERE spatial_component_id = %s "
                "AND status = 'historical'",
                [component.pk],
            )
            cursor.execute(
                "UPDATE mpas SET status = 'archived', archived_at = %s "
                "WHERE mpa_id = %s",
                [timezone.now(), self.mpa_id],
            )
        component = MpaSpatialComponent.objects.select_related("mpa").get(pk=component.pk)
        archived = resolve_public_boundary(component)
        self.assertFalse(archived.eligible)
        self.assertEqual(archived.source, "none")

    def test_retired_component_is_not_public_and_pending_is_not_selected(self):
        pending = self._component(
            name="Pending only",
            boundary_wkt="MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))",
            boundary_status="pending",
        )
        pending = MpaSpatialComponent.objects.select_related("mpa").get(pk=pending.pk)
        resolution = resolve_public_boundary(pending)
        self.assertFalse(resolution.eligible)
        self.assertEqual(resolution.verification_state, "pending")

        unverified = self._component(
            name="Unverified current",
            boundary_wkt="MULTIPOLYGON(((1 0, 2 0, 2 1, 1 1, 1 0)))",
            verification_status="unreviewed",
        )
        unverified = MpaSpatialComponent.objects.select_related("mpa").get(pk=unverified.pk)
        unresolved = resolve_public_boundary(unverified)
        self.assertFalse(unresolved.eligible)
        self.assertEqual(unresolved.verification_state, "explicitly_unverified")

        verified = self._component(
            name="Verified current",
            boundary_wkt="MULTIPOLYGON(((2 0, 3 0, 3 1, 2 1, 2 0)))",
            verification_status="verified",
            component_verification="verified",
        )
        verified = MpaSpatialComponent.objects.select_related("mpa").get(pk=verified.pk)
        published = resolve_public_boundary(verified)
        self.assertTrue(published.eligible)
        self.assertEqual(published.source, "current")
        self.assertEqual(published.verification_state, "verified")

        retired = self._component(name="Retired publication", status="retired")
        retired = MpaSpatialComponent.objects.select_related("mpa").get(pk=retired.pk)
        self.assertFalse(resolve_public_boundary(retired).eligible)

    def test_publication_labels_legacy_geometry_and_requires_eligible_verification(self):
        component = self._component(
            name="Legacy publication",
            component_verification="verified",
        )
        with connection.cursor() as cursor:
            cursor.execute(
                "UPDATE mpa_spatial_components "
                "SET boundary = ST_GeomFromText(%s, 4326) "
                "WHERE spatial_component_id = %s",
                [
                    "MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))",
                    component.pk,
                ],
            )
        component = MpaSpatialComponent.objects.select_related("mpa").get(pk=component.pk)
        legacy = resolve_public_boundary(component)
        self.assertTrue(legacy.eligible)
        self.assertEqual(legacy.source, "legacy")
        self.assertEqual(legacy.verification_state, "verified")

        MpaSpatialComponent.objects.filter(pk=component.pk).update(
            verification_status="unreviewed"
        )
        component = MpaSpatialComponent.objects.select_related("mpa").get(pk=component.pk)
        unverified = resolve_public_boundary(component)
        self.assertFalse(unverified.eligible)
        self.assertEqual(unverified.source, "none")
        self.assertEqual(unverified.verification_state, "explicitly_unverified")

    def test_promotion_preparation_requires_pending_and_valid_revision(self):
        component = self._component(name="Promotion component")
        pending = MpaComponentBoundaryVersion.objects.create(
            boundary_version_id=uuid.uuid4(),
            spatial_component=component,
            geometry=geometry(
                "MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))"
            ),
            status="pending",
            verification_status="unreviewed",
            created_at=timezone.now(),
            updated_at=timezone.now(),
        )
        result = validate_boundary_promotion_candidate(pending, component=component)
        self.assertTrue(result.valid)

        pending.status = "draft"
        result = validate_boundary_promotion_candidate(pending, component=component)
        self.assertIn("boundary_not_pending", {issue.code for issue in result.errors})

        pending.status = "pending"
        second_pending = MpaComponentBoundaryVersion.objects.create(
            boundary_version_id=uuid.uuid4(),
            spatial_component=component,
            geometry=geometry(
                "MULTIPOLYGON(((0 0, 0.5 0, 0.5 0.5, 0 0.5, 0 0)))"
            ),
            status="pending",
            verification_status="unreviewed",
            created_at=timezone.now(),
            updated_at=timezone.now(),
        )
        conflict = validate_boundary_promotion_candidate(pending, component=component)
        self.assertIn("competing_pending_boundary", {issue.code for issue in conflict.errors})
        self.assertEqual(second_pending.status, "pending")
