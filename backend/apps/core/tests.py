import os
import unittest

from django.conf import settings
from django.db import DatabaseError, connection
from django.test import SimpleTestCase
from django.urls import reverse


class HealthEndpointTests(SimpleTestCase):
    def test_health_returns_stable_json(self):
        response = self.client.get(reverse("health"))

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {"status": "ok", "service": "ppc-mpa-api"},
        )

    def test_health_does_not_expose_database_or_environment_details(self):
        response = self.client.get(reverse("health"))

        self.assertNotIn("database", response.json())
        self.assertNotIn("settings", response.json())

    def test_unconfigured_origins_are_not_reflected_by_cors(self):
        response = self.client.get(
            reverse("health"),
            HTTP_ORIGIN="https://untrusted.example.invalid",
        )

        self.assertFalse(settings.CORS_ALLOW_ALL_ORIGINS)
        self.assertNotIn("Access-Control-Allow-Origin", response.headers)


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with safe DB_* settings to run read-only integration tests.",
)
class ExistingSchemaReadTests(unittest.TestCase):
    def test_postgis_and_authoritative_mpa_table_are_readable(self):
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT PostGIS_Version(), to_regclass('public.mpas') IS NOT NULL"
                )
                postgis_version, mpa_table_exists = cursor.fetchone()
                self.assertTrue(postgis_version)
                self.assertTrue(mpa_table_exists)

                cursor.execute("SELECT count(*) FROM public.mpas")
                self.assertGreaterEqual(cursor.fetchone()[0], 0)
        except DatabaseError as exc:
            self.fail(f"Read-only PostGIS/schema check failed: {exc}")
