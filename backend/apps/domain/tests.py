import os
import unittest
import uuid

from django.contrib.gis.db import models as gis_models
from django.db import connection, models, transaction
from django.test import SimpleTestCase, TestCase

from .models import (
    MAPPED_MODELS,
    ApprovalRequest,
    AuditLog,
)
from .models.enums import (
    ApprovalAction,
    ApprovalRequestType,
    ApprovalStatus,
    AssessmentStatus,
    BoundaryVersionStatus,
    CoordinateSourceType,
    EcosystemRecordKind,
    GeometryLifecycleStatus,
    MpaStatus,
    OrdinanceLegalStatus,
    OrdinanceLifecycleStatus,
    OrdinanceRelationshipType,
    OrdinanceRuleType,
    SpatialComponentStatus,
    SpatialPointStatus,
    UserStatus,
    VerificationStatus,
)
from .models.identity import User
from .models.mpa import (
    Mpa,
    MpaComponentBoundaryVersion,
    MpaGeometry,
    MpaSpatialComponent,
)
from .models.ordinance import (
    Ordinance,
    OrdinanceRule,
    OrdinanceSpatialSource,
    OrdinanceSpatialPoint,
)
from .models.workflow import Notification


MODEL_PRIMARY_KEYS = {
    "roles": "role_id",
    "users": "user_id",
    "mpas": "mpa_id",
    "ordinances": "ordinance_id",
    "mpa_geometries": "geometry_id",
    "mpa_spatial_components": "spatial_component_id",
    "source_documents": "source_document_id",
    "ordinance_dates": "ordinance_date_id",
    "ordinance_sections": "section_id",
    "ordinance_rules": "rule_id",
    "ordinance_relationships": "relationship_id",
    "ordinance_declared_areas": "declared_area_id",
    "ordinance_map_references": "map_reference_id",
    "ordinance_spatial_sources": "spatial_source_id",
    "ordinance_spatial_points": "spatial_point_id",
    "effectiveness_assessments": "assessment_id",
    "meat_items": "meat_item_id",
    "meat_assessment_responses": "response_id",
    "ecosystem_records": "ecosystem_record_id",
    "field_incidents": "incident_id",
    "field_incident_analysis": "analysis_id",
    "approval_requests": "approval_request_id",
    "notifications": "notification_id",
    "audit_logs": "audit_log_id",
    "system_settings": "setting_key",
    "mpa_component_boundary_versions": "boundary_version_id",
    "research_api_clients": "research_client_id",
    "research_api_access_logs": "access_log_id",
    "research_access_requests": "request_id",
    "research_api_claims": "claim_id",
    "research_access_request_items": "request_item_id",
    "research_access_request_item_targets": "request_item_target_id",
    "research_access_grants": "grant_id",
    "research_access_grant_items": "grant_item_id",
    "research_access_grant_item_targets": "grant_item_target_id",
    "protected_authority_holders": "holder_id",
    "authority_requests": "request_id",
    "activity_icons": "activity_icon_id",
}


class DomainModelMappingTests(SimpleTestCase):
    def test_all_authoritative_tables_have_an_unmanaged_model(self):
        self.assertEqual(len(MAPPED_MODELS), 39)
        self.assertEqual(
            {model._meta.db_table for model in MAPPED_MODELS},
            set(MODEL_PRIMARY_KEYS) | {"ordinance_mpas"},
        )
        self.assertEqual(
            {model._meta.db_table for model in MAPPED_MODELS},
            {model._meta.db_table for model in MAPPED_MODELS if not model._meta.managed},
        )

    def test_explicit_primary_keys_match_the_sql_schema(self):
        for model in MAPPED_MODELS:
            table = model._meta.db_table
            if table == "ordinance_mpas":
                self.assertEqual(
                    model._meta.pk.field_names, ("ordinance", "mpa")
                )
                self.assertEqual(
                    model._meta.pk.columns, ("ordinance_id", "mpa_id")
                )
                continue
            primary_key = model._meta.pk
            self.assertEqual(primary_key.name, MODEL_PRIMARY_KEYS[table])
            if table == "system_settings":
                self.assertIsInstance(primary_key, models.CharField)
            else:
                self.assertIsInstance(primary_key, models.UUIDField)

    def test_geometry_and_nullable_legacy_fields_are_mapped(self):
        self.assertIsInstance(MpaGeometry._meta.get_field("geometry"), gis_models.MultiPolygonField)
        self.assertIsInstance(MpaSpatialComponent._meta.get_field("boundary"), gis_models.MultiPolygonField)
        self.assertIsInstance(
            MpaComponentBoundaryVersion._meta.get_field("geometry"),
            gis_models.MultiPolygonField,
        )
        self.assertIsInstance(
            OrdinanceSpatialPoint._meta.get_field("geometry"),
            gis_models.PointField,
        )
        self.assertEqual(MpaComponentBoundaryVersion._meta.get_field("geometry").srid, 4326)
        self.assertEqual(OrdinanceSpatialPoint._meta.get_field("geometry").srid, 4326)
        self.assertTrue(MpaGeometry._meta.get_field("geometry").null)
        self.assertTrue(MpaSpatialComponent._meta.get_field("boundary").null)
        self.assertTrue(
            MpaComponentBoundaryVersion._meta.get_field("verification_status").null
        )
        self.assertTrue(
            MpaComponentBoundaryVersion._meta.get_field("source_checked").null
        )
        self.assertTrue(
            OrdinanceSpatialPoint._meta.get_field("sequence_number").null
        )

    def test_relationship_deletion_metadata_matches_sql_policies(self):
        self.assertIs(Mpa._meta.get_field("created_by").remote_field.on_delete, models.SET_NULL)
        self.assertIs(MpaSpatialComponent._meta.get_field("mpa").remote_field.on_delete, models.RESTRICT)
        self.assertIs(
            MpaComponentBoundaryVersion._meta.get_field("verified_by").remote_field.on_delete,
            models.RESTRICT,
        )
        self.assertIs(
            AuditLog._meta.get_field("approval_request").remote_field.on_delete,
            models.RESTRICT,
        )
        self.assertIs(
            Notification._meta.get_field("request").remote_field.on_delete,
            models.SET_NULL,
        )
        from .models import MeatAssessmentResponse

        self.assertIs(
            MeatAssessmentResponse._meta.get_field("assessment").remote_field.on_delete,
            models.CASCADE,
        )

    def test_enum_choices_and_legal_lifecycle_separation(self):
        self.assertEqual(set(UserStatus.values), {"active", "inactive", "suspended"})
        self.assertEqual(set(MpaStatus.values), {"active", "pending", "review", "archived"})
        self.assertEqual(
            set(GeometryLifecycleStatus.values),
            {"candidate", "needs_review", "verified", "published", "rejected"},
        )
        self.assertEqual(
            set(VerificationStatus.values),
            {"unreviewed", "reviewed", "verified", "rejected", "unresolved"},
        )
        self.assertEqual(
            set(BoundaryVersionStatus.values),
            {"draft", "pending", "current", "historical", "rejected"},
        )
        self.assertEqual(set(SpatialComponentStatus.values), {"active", "retired"})
        self.assertEqual(
            set(OrdinanceLegalStatus.values),
            {"active", "amended", "replaced", "repealed"},
        )
        self.assertEqual(set(OrdinanceLifecycleStatus.values), {"active", "retired"})
        self.assertEqual(
            set(OrdinanceRelationshipType.values),
            {"amends", "replaces", "repeals", "references"},
        )
        self.assertIn("permitted", OrdinanceRuleType.values)
        self.assertIn("geographic-ddm", CoordinateSourceType.values)
        self.assertIn("projected-xy", CoordinateSourceType.values)
        self.assertIn("textual-boundary", CoordinateSourceType.values)
        self.assertIn("map-reference", CoordinateSourceType.values)
        self.assertIn("baseline", EcosystemRecordKind.values)
        self.assertIn("monitoring", EcosystemRecordKind.values)
        self.assertEqual(
            set(SpatialPointStatus.values),
            {"unresolved", "unreviewed", "verified", "rejected"},
        )
        self.assertEqual(
            set(AssessmentStatus.values),
            {"draft", "submitted", "reviewed", "returned"},
        )
        self.assertEqual(
            set(ApprovalRequestType.values),
            {"ordinance", "mpa_boundary", "mpa", "mpa_component"},
        )
        self.assertEqual(
            set(ApprovalAction.values),
            {"create", "update", "delete", "archive", "retire", "reactivate", "amend", "replace", "repeal"},
        )
        self.assertEqual(set(ApprovalStatus.values), {"pending", "approved", "rejected"})
        self.assertIn("current", BoundaryVersionStatus.values)

    def test_decimals_and_dates_preserve_sql_types(self):
        self.assertEqual(
            (
                Ordinance._meta.get_field("date_enacted").get_internal_type(),
                MpaComponentBoundaryVersion._meta.get_field("declared_area_ha").max_digits,
                MpaComponentBoundaryVersion._meta.get_field("declared_area_ha").decimal_places,
            ),
            ("DateField", 14, 4),
        )
        self.assertEqual(
            MpaComponentBoundaryVersion._meta.get_field("effective_date").get_internal_type(),
            "DateField",
        )
        self.assertEqual(
            OrdinanceSpatialPoint._meta.get_field("latitude").decimal_places,
            7,
        )
        self.assertEqual(
            OrdinanceSpatialSource._meta.get_field("source_x").db_type(connection),
            "numeric",
        )

    def test_ordinance_rule_structured_fields_are_nullable_unmanaged_columns(self):
        self.assertFalse(OrdinanceRule._meta.managed)
        self.assertTrue(OrdinanceRule._meta.get_field("rule_label").null)
        self.assertEqual(
            (
                OrdinanceRule._meta.get_field("penalty_amount").max_digits,
                OrdinanceRule._meta.get_field("penalty_amount").decimal_places,
                OrdinanceRule._meta.get_field("penalty_currency").max_length,
                OrdinanceRule._meta.get_field("penalty_currency").null,
            ),
            (14, 2, 3, True),
        )

    def test_user_display_does_not_expose_password_hash(self):
        user = User(display_name="Test Staff", password_hash="sensitive-hash")
        self.assertEqual(str(user), "Test Staff")
        self.assertNotIn("sensitive-hash", str(user))


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class ExistingDomainSchemaTests(TestCase):
    def test_tables_columns_counts_and_spatial_orm_traversal(self):
        table_names = set(connection.introspection.table_names())
        expected_tables = {model._meta.db_table for model in MAPPED_MODELS}
        self.assertTrue(expected_tables.issubset(table_names))

        for model in MAPPED_MODELS:
            with self.subTest(table=model._meta.db_table):
                with connection.cursor() as cursor:
                    description = connection.introspection.get_table_description(
                        cursor, model._meta.db_table
                    )
                # Database-generated columns are deliberately unmapped (ordinance_rules.custom_icon_id, migration 019): a mapped
                # column would enter the row snapshots that pending proposals are compared with.
                with connection.cursor() as cursor:
                    cursor.execute(
                        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' "
                        "AND table_name = %s AND is_generated = 'ALWAYS'",
                        [model._meta.db_table],
                    )
                    generated = {row[0] for row in cursor.fetchall()}
                description = [column for column in description if column.name not in generated]
                actual_columns = {column.name for column in description}
                actual_nullability = {
                    column.name: column.null_ok for column in description
                }
                mapped_columns = {
                    field.column
                    for field in model._meta.local_concrete_fields
                    if field.column is not None
                }
                self.assertEqual(mapped_columns, actual_columns)
                self.assertEqual(
                    {
                        field.column: field.null
                        for field in model._meta.local_concrete_fields
                        if field.column is not None
                    },
                    actual_nullability,
                )
                self.assertGreaterEqual(model.objects.count(), 0)

        self._assert_orm_fixture_traversals()

    def _assert_orm_fixture_traversals(self):
        from datetime import date

        from django.db import connection

        role_id, user_id, mpa_id, ordinance_id, second_ordinance_id = [
            uuid.uuid4() for _ in range(5)
        ]
        component_id, version_id, assessment_id, item_id, request_id = [
            uuid.uuid4() for _ in range(5)
        ]
        relationship_id, rule_id = uuid.uuid4(), uuid.uuid4()

        with transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute(
                    "INSERT INTO roles (role_id, role_code, role_name) VALUES (%s, %s, %s)",
                    [role_id, f"t-{role_id.hex[:12]}", "Test role"],
                )
                cursor.execute(
                    "INSERT INTO users (user_id, role_id, email, display_name) "
                    "VALUES (%s, %s, %s, %s)",
                    [user_id, role_id, f"{user_id}@example.invalid", "Test User"],
                )
                cursor.execute(
                    "INSERT INTO mpas (mpa_id, name, mpa_type) VALUES (%s, %s, %s)",
                    [mpa_id, "ORM fixture MPA", "marine sanctuary"],
                )
                cursor.execute(
                    "INSERT INTO ordinances "
                    "(ordinance_id, ordinance_number, title, issuing_body) "
                    "VALUES (%s, %s, %s, %s), (%s, %s, %s, %s)",
                    [
                        ordinance_id,
                        "ORM-1",
                        "Fixture ordinance",
                        "Fixture council",
                        second_ordinance_id,
                        "ORM-2",
                        "Related ordinance",
                        "Fixture council",
                    ],
                )
                cursor.execute(
                    "INSERT INTO ordinance_mpas (ordinance_id, mpa_id) VALUES (%s, %s)",
                    [ordinance_id, mpa_id],
                )
                cursor.execute(
                    "INSERT INTO mpa_spatial_components "
                    "(spatial_component_id, mpa_id, source_ordinance_id, name, component_type) "
                    "VALUES (%s, %s, %s, %s, %s)",
                    [component_id, mpa_id, ordinance_id, "Fixture component", "zone"],
                )
                cursor.execute(
                    "INSERT INTO mpa_component_boundary_versions "
                    "(boundary_version_id, spatial_component_id, geometry, status, "
                    "verification_status, source_ordinance_id) "
                    "VALUES (%s, %s, ST_GeomFromText(%s, 4326), 'current', 'verified', %s)",
                    [
                        version_id,
                        component_id,
                        "MULTIPOLYGON(((121 9, 122 9, 122 10, 121 10, 121 9)))",
                        ordinance_id,
                    ],
                )
                cursor.execute(
                    "INSERT INTO ordinance_relationships "
                    "(relationship_id, source_ordinance_id, target_ordinance_id, "
                    "relationship_type, verification_status) "
                    "VALUES (%s, %s, %s, 'references', 'unreviewed')",
                    [relationship_id, ordinance_id, second_ordinance_id],
                )
                cursor.execute(
                    "INSERT INTO ordinance_rules "
                    "(rule_id, ordinance_id, spatial_component_id, rule_type, description) "
                    "VALUES (%s, %s, %s, 'permitted', 'Fixture rule')",
                    [rule_id, ordinance_id, component_id],
                )
                cursor.execute(
                    "INSERT INTO effectiveness_assessments "
                    "(assessment_id, mpa_id, assessment_date, submitted_by, evaluator_name) "
                    "VALUES (%s, %s, %s, %s, %s)",
                    [assessment_id, mpa_id, date(2026, 1, 1), user_id, "Fixture evaluator"],
                )
                cursor.execute(
                    "INSERT INTO meat_items "
                    "(meat_item_id, item_code, level_number, title, guide_question, "
                    "max_points, sequence_number) "
                    "VALUES (%s, %s, 1, %s, %s, 3, 9999)",
                    [item_id, f"T{item_id.hex[:12]}", "Fixture item", "Fixture question"],
                )
                cursor.execute(
                    "INSERT INTO meat_assessment_responses "
                    "(response_id, assessment_id, meat_item_id, actual_points) "
                    "VALUES (%s, %s, %s, 3)",
                    [uuid.uuid4(), assessment_id, item_id],
                )
                cursor.execute(
                    "INSERT INTO approval_requests "
                    "(approval_request_id, request_type, action, requester_id, status, "
                    "proposed_payload, target_mpa_id, target_spatial_component_id, "
                    "target_boundary_version_id) "
                    "VALUES (%s, 'mpa_boundary', 'update', %s, 'pending', '{}'::jsonb, %s, %s, %s)",
                    [request_id, user_id, mpa_id, component_id, version_id],
                )

            mpa = Mpa.objects.get(pk=mpa_id)
            component = mpa.spatial_components.get(pk=component_id)
            version = component.boundary_versions.get(pk=version_id)
            self.assertEqual(version.geometry.srid, 4326)
            self.assertEqual(version.geometry.geom_type, "MultiPolygon")
            self.assertEqual(version.source_ordinance.ordinance_number, "ORM-1")

            ordinance = Ordinance.objects.get(pk=ordinance_id)
            self.assertEqual(ordinance.mpas.get(pk=mpa_id).name, "ORM fixture MPA")
            self.assertEqual(ordinance.outgoing_relationships.count(), 1)
            self.assertEqual(
                ordinance.rules.get(
                    pk=rule_id,
                    rule_type="permitted",
                ).spatial_component,
                component,
            )

            response = mpa.effectiveness_assessments.get(pk=assessment_id).responses.get()
            self.assertEqual(response.meat_item.item_code, f"T{item_id.hex[:12]}")

            request = ApprovalRequest.objects.get(pk=request_id)
            self.assertEqual(request.target_mpa, mpa)
            self.assertEqual(request.target_spatial_component, component)
            self.assertEqual(request.target_boundary_version, version)

            transaction.set_rollback(True)
