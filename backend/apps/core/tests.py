import os
import time
import unittest
from unittest.mock import patch

from django.conf import settings
from django.db import DatabaseError, connection
from django.http import HttpResponse
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from redis.exceptions import RedisError
from rest_framework.exceptions import APIException
from rest_framework.throttling import AnonRateThrottle
from rest_framework.test import APIRequestFactory

from apps.core.exception_handler import custom_exception_handler
from apps.core.middleware import SlowRequestMonitorMiddleware
from apps.core.throttles import (
    CacheFailureSafeAnonRateThrottle,
    SharedCacheUnavailable,
)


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
class MonitoringBehaviorTests(SimpleTestCase):
    def test_throttled_requests_log_a_safe_event(self):
        request = APIRequestFactory().get(
            "/api/v1/public/mpas/",
            HTTP_AUTHORIZATION="Bearer super-secret-token",
        )
        view = object()

        with patch.object(AnonRateThrottle, "allow_request", return_value=False):
            with patch("apps.core.throttles.logger") as mock_logger:
                allowed = CacheFailureSafeAnonRateThrottle().allow_request(request, view)

        self.assertFalse(allowed)
        self.assertEqual(mock_logger.warning.call_count, 1)
        log_message = mock_logger.warning.call_args[0][0]
        self.assertIn("event=api_throttled", log_message)
        self.assertIn("status=429", log_message)
        self.assertNotIn("super-secret-token", str(mock_logger.warning.call_args))

    def test_shared_cache_unavailable_logs_a_diagnostic_event(self):
        request = APIRequestFactory().get("/api/v1/public/mpas/")
        view = object()

        with patch.object(AnonRateThrottle, "allow_request", side_effect=RedisError("down")):
            with patch("apps.core.throttles.logger") as mock_logger:
                with self.assertRaises(SharedCacheUnavailable):
                    CacheFailureSafeAnonRateThrottle().allow_request(request, view)

        self.assertEqual(mock_logger.warning.call_count, 1)
        log_message = mock_logger.warning.call_args[0][0]
        self.assertIn("event=cache_unavailable", log_message)
        self.assertIn("status=503", log_message)
        self.assertIn("component=throttling", log_message)

    def test_503_cache_exception_is_logged_without_leaking_details(self):
        request = APIRequestFactory().get("/api/v1/public/mpas/")
        exception = SharedCacheUnavailable("INTERNAL_ONLY_MARKER")

        with patch("apps.core.exception_handler.logger") as mock_logger:
            response = custom_exception_handler(exception, {"request": request})

        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            response.data,
            {"detail": "Request limiting is temporarily unavailable."},
        )
        self.assertNotIn("INTERNAL_ONLY_MARKER", str(response.data))
        log_message = mock_logger.warning.call_args[0][0]
        self.assertIn("event=cache_unavailable", log_message)
        self.assertIn("status=503", log_message)

    def test_unexpected_server_errors_are_logged(self):
        request = APIRequestFactory().get("/api/v1/health/")
        exception = APIException("INTERNAL_ONLY_MARKER")

        with patch("apps.core.exception_handler.logger") as mock_logger:
            response = custom_exception_handler(exception, {"request": request})

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.data, {"detail": "A server error occurred."})
        self.assertNotIn("INTERNAL_ONLY_MARKER", str(response.data))
        self.assertEqual(mock_logger.exception.call_count, 1)
        log_message = mock_logger.exception.call_args[0][0]
        self.assertIn("event=unexpected_server_error", log_message)
        self.assertEqual(mock_logger.exception.call_args[0][1], 500)

    def test_unexpected_503_details_are_redacted(self):
        request = APIRequestFactory().get("/api/v1/health/")
        exception = APIException("INTERNAL_ONLY_MARKER")
        exception.status_code = 503

        with patch("apps.core.exception_handler.logger") as mock_logger:
            response = custom_exception_handler(exception, {"request": request})

        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.data, {"detail": "A server error occurred."})
        self.assertNotIn("INTERNAL_ONLY_MARKER", str(response.data))
        self.assertEqual(mock_logger.exception.call_count, 1)

    @override_settings(SLOW_REQUEST_THRESHOLD_MS=1)
    def test_slow_request_logs_warning(self):
        def delayed_get_response(request):
            time.sleep(0.02)
            return HttpResponse("ok")

        with patch("apps.core.middleware.logger") as mock_logger:
            middleware = SlowRequestMonitorMiddleware(delayed_get_response)
            response = middleware(APIRequestFactory().get("/api/v1/public/mpas/"))

        self.assertEqual(response.status_code, 200)
        self.assertEqual(mock_logger.warning.call_count, 1)
        log_message = mock_logger.warning.call_args[0][0]
        self.assertIn("event=slow_request", log_message)
        self.assertIn("duration_ms", log_message)

    @override_settings(SLOW_REQUEST_THRESHOLD_MS=1000)
    def test_fast_requests_do_not_log_slow_warning(self):
        with patch("apps.core.middleware.logger") as mock_logger:
            middleware = SlowRequestMonitorMiddleware(lambda request: HttpResponse("ok"))
            response = middleware(APIRequestFactory().get("/api/v1/health/"))

        self.assertEqual(response.status_code, 200)
        mock_logger.warning.assert_not_called()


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
