import os
from pathlib import Path

from django.conf import settings
from django.db import connections
from django.test.runner import DiscoverRunner

from .test_database_guard import install_connection_guard, remove_connection_guard


_SQL_SCHEMA_FILES = (
    "ppc_mpa_schema.sql",
    "migrations/001_component_boundary_versions.sql",
    "migrations/002_lifecycle_legal_alignment.sql",
    "migrations/003_provenance_ecosystem_alignment.sql",
    "migrations/004_approval_workflow_alignment.sql",
    "migrations/005_meat_catalog_seed.sql",
    "migrations/006_field_incident_workflow.sql",
    "migrations/007_user_identity_management.sql",
    "migrations/008_ordinance_rule_structured_fields.sql",
    "migrations/009_manual_mpa_legal_spatial_entry.sql",
    "migrations/010_admin_self_review_approval.sql",
    "migrations/011_research_api_credentials.sql",
    "migrations/012_research_access_requests.sql",
    "migrations/013_ecosystem_verification.sql",
    "migrations/014_incident_stats_scope.sql",
    "migrations/015_ordinance_legal_lifecycle_actions.sql",
    "migrations/016_research_access_targets.sql",
    "migrations/017_protected_authority.sql",
    "migrations/018_user_soft_removal.sql",
    "migrations/019_activity_icons.sql",
    "migrations/020_meat_assessment_lifecycle.sql",
)
_SQL_VALIDATION_FILES = (
    "migrations/020_meat_assessment_lifecycle_validation.sql",
    "migrations/019_activity_icons_validation.sql",
    "migrations/018_user_soft_removal_validation.sql",
    "migrations/017_protected_authority_validation.sql",
    "migrations/016_research_access_targets_validation.sql",
    "migrations/015_ordinance_legal_lifecycle_actions_validation.sql",
    "migrations/014_incident_stats_scope_validation.sql",
    "migrations/013_ecosystem_verification_validation.sql",
    "migrations/012_research_access_requests_validation.sql",
    "migrations/011_research_api_credentials_validation.sql",
    "migrations/010_admin_self_review_approval_validation.sql",
    "migrations/009_manual_mpa_legal_spatial_entry_validation.sql",
    "migrations/008_ordinance_rule_structured_fields_validation.sql",
    "ppc_mpa_schema_validation.sql",
)
_SQL_OWNED_TABLES = (
    "roles",
    "users",
    "mpas",
    "ordinances",
    "mpa_geometries",
    "mpa_spatial_components",
    "ordinance_mpas",
    "source_documents",
    "ordinance_dates",
    "ordinance_sections",
    "ordinance_rules",
    "ordinance_relationships",
    "ordinance_declared_areas",
    "ordinance_map_references",
    "ordinance_spatial_sources",
    "ordinance_spatial_points",
    "effectiveness_assessments",
    "meat_items",
    "meat_assessment_responses",
    "ecosystem_records",
    "field_incidents",
    "field_incident_analysis",
    "approval_requests",
    "notifications",
    "audit_logs",
    "system_settings",
    "mpa_component_boundary_versions",
    "research_api_clients",
    "research_api_access_logs",
    "research_access_requests",
    "research_api_claims",
    "research_access_request_items",
    "research_access_request_item_targets",
    "research_access_grants",
    "research_access_grant_items",
    "research_access_grant_item_targets",
    "protected_authority_holders",
    "authority_requests",
    "activity_icons",
)


def _database_tests_enabled():
    return os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}


class AuthoritativeSchemaDiscoverRunner(DiscoverRunner):
    def setup_test_environment(self, **kwargs):
        # Fail closed before anything is imported or provisioned: from here until teardown no
        # connection to a non-test_ database can be opened (see test_database_guard.py).
        install_connection_guard()
        super().setup_test_environment(**kwargs)

    def teardown_test_environment(self, **kwargs):
        try:
            super().teardown_test_environment(**kwargs)
        finally:
            remove_connection_guard()

    def get_databases(self, suite):
        databases = dict(super().get_databases(suite))
        # A selection made only of plain unittest.TestCase classes declares no databases, so Django
        # would skip creating test_<name>. When database tests are enabled, always provision it.
        if _database_tests_enabled():
            databases.setdefault("default", False)
        return databases

    def setup_databases(self, **kwargs):
        aliases = kwargs.get("aliases")
        if aliases is not None and "default" not in aliases:
            return super().setup_databases(**kwargs)

        configured = settings.DATABASES["default"]
        normal_name = str(configured["NAME"])
        test_name = (configured.get("TEST") or {}).get("NAME") or f"test_{normal_name}"
        if not test_name.startswith("test_") or test_name == normal_name:
            raise RuntimeError(
                "Refusing SQL test-schema bootstrap: the configured test database "
                "must be a distinct database whose name starts with 'test_'."
            )

        old_config = super().setup_databases(**kwargs)
        try:
            self._bootstrap_authoritative_schema(test_name)
        except Exception:
            super().teardown_databases(old_config)
            raise
        return old_config

    def _bootstrap_authoritative_schema(self, expected_test_name):
        connection = connections["default"]
        active_name = str(connection.settings_dict["NAME"])
        if active_name != expected_test_name or not active_name.startswith("test_"):
            raise RuntimeError(
                "Refusing SQL test-schema bootstrap: active database does not match "
                "the configured isolated test database."
            )

        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT tablename FROM pg_catalog.pg_tables "
                "WHERE schemaname = 'public' AND tablename = ANY(%s)",
                [list(_SQL_OWNED_TABLES)],
            )
            existing_domain_tables = [row[0] for row in cursor.fetchall()]
        if existing_domain_tables:
            raise RuntimeError(
                "Refusing to apply the fresh SQL schema because SQL-owned domain "
                f"tables already exist in the test database: {', '.join(existing_domain_tables)}."
            )

        database_dir = Path(settings.BASE_DIR).parent / "database"
        raw_connection = connection.connection
        with raw_connection.cursor() as cursor:
            for relative_path in _SQL_SCHEMA_FILES:
                sql_path = database_dir / relative_path
                if not sql_path.is_file():
                    raise RuntimeError(
                        f"Required authoritative SQL schema file is missing: {relative_path}"
                    )
                cursor.execute(sql_path.read_text(encoding="utf-8"), prepare=False)
            for relative_path in _SQL_VALIDATION_FILES:
                sql_path = database_dir / relative_path
                if not sql_path.is_file():
                    raise RuntimeError(
                        f"Required SQL validation file is missing: {relative_path}"
                    )
                cursor.execute(sql_path.read_text(encoding="utf-8"), prepare=False)
