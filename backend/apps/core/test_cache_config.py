import inspect
from types import SimpleNamespace
from unittest.mock import patch

from django.conf import settings
from django.core.cache import cache, caches
from django.core.cache.backends.redis import RedisCache
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIRequestFactory
from rest_framework.settings import api_settings

from redis.connection import SSLConnection

from apps.api.throttles import PublicGisRateThrottle
from apps.core.cache_config import KEY_PREFIX, KEY_VERSION, build_cache_settings
from apps.core.throttles import (
    AuthenticatedUserRateThrottle,
    CacheFailureSafeAnonRateThrottle,
    CacheFailureSafeScopedRateThrottle,
)
from apps.identity.account_views import AdminTargetPasswordResetThrottle


class CacheConfigurationTests(SimpleTestCase):
    def test_development_without_cache_url_uses_locmem(self):
        configured = build_cache_settings(debug=True, cache_url="")

        self.assertEqual(
            configured["default"]["BACKEND"],
            "django.core.cache.backends.locmem.LocMemCache",
        )
        self.assertEqual(configured["default"]["KEY_PREFIX"], KEY_PREFIX)
        self.assertEqual(configured["default"]["VERSION"], KEY_VERSION)

    def test_shared_cache_url_selects_django_redis_cache_backend(self):
        cache_url = "redis://cache.invalid:6379/2"
        configured = build_cache_settings(debug=True, cache_url=cache_url)

        self.assertEqual(
            configured["default"]["BACKEND"],
            "django.core.cache.backends.redis.RedisCache",
        )
        self.assertEqual(configured["default"]["LOCATION"], cache_url)
        self.assertEqual(configured["default"]["KEY_PREFIX"], KEY_PREFIX)
        self.assertEqual(configured["default"]["VERSION"], KEY_VERSION)

        with override_settings(CACHES=configured):
            backend = caches["default"]
            self.assertEqual(
                backend.__class__.__module__,
                "django.core.cache.backends.redis",
            )
            self.assertEqual(backend.__class__.__name__, "RedisCache")

    def test_tls_redis_url_is_accepted_without_disabling_tls_validation(self):
        cache_url = "rediss://cache.invalid:6379/2"
        configured = build_cache_settings(debug=True, cache_url=cache_url)

        self.assertEqual(configured["default"]["LOCATION"], cache_url)
        with override_settings(CACHES=configured):
            backend = caches["default"]
            self.assertEqual(backend.__class__.__name__, "RedisCache")
            pool = backend._cache.get_client().connection_pool
            self.assertIs(pool.connection_class, SSLConnection)
            self.assertEqual(
                inspect.signature(SSLConnection).parameters[
                    "ssl_cert_reqs"
                ].default,
                "required",
            )

    def test_redis_connection_pool_is_bounded_with_socket_timeouts(self):
        configured = build_cache_settings(
            debug=True,
            cache_url="redis://cache.invalid:6379/2",
        )

        self.assertEqual(
            configured["default"]["OPTIONS"],
            {
                "max_connections": 5,
                "socket_connect_timeout": 3,
                "socket_timeout": 3,
            },
        )
        with override_settings(CACHES=configured):
            pool = caches["default"]._cache.get_client().connection_pool
            self.assertEqual(pool.max_connections, 5)
            self.assertEqual(pool.connection_kwargs["socket_connect_timeout"], 3)
            self.assertEqual(pool.connection_kwargs["socket_timeout"], 3)

    def test_independent_redis_cache_clients_share_throttle_state(self):
        shared_values = {}

        class FakePool:
            @classmethod
            def from_url(cls, url, **options):
                return url

        class FakeRedis:
            def __init__(self, connection_pool):
                self.connection_pool = connection_pool

            def set(self, key, value, ex=None, nx=False):
                if nx and key in shared_values:
                    return False
                shared_values[key] = (value, ex)
                return True

            def get(self, key):
                stored = shared_values.get(key)
                return None if stored is None else stored[0]

        from unittest.mock import patch

        with (
            patch("redis.ConnectionPool", FakePool),
            patch("redis.Redis", FakeRedis),
        ):
            first_process_cache = RedisCache(
                "redis://cache.invalid:6379/2",
                {"KEY_PREFIX": KEY_PREFIX, "VERSION": KEY_VERSION},
            )
            second_process_cache = RedisCache(
                "redis://cache.invalid:6379/2",
                {"KEY_PREFIX": KEY_PREFIX, "VERSION": KEY_VERSION},
            )
            first_process_cache.set("throttle_anon_test-ip", [123], timeout=60)

            self.assertEqual(
                second_process_cache.get("throttle_anon_test-ip"),
                [123],
            )
            stored_value = next(iter(shared_values.values()))
            self.assertEqual(stored_value[1], 60)

    def test_production_without_shared_cache_fails_closed(self):
        with self.assertRaisesRegex(RuntimeError, "CACHE_URL must be configured"):
            build_cache_settings(debug=False, cache_url="")

    def test_unsupported_cache_url_scheme_fails_configuration(self):
        with self.assertRaisesRegex(RuntimeError, "redis:// or rediss://"):
            build_cache_settings(debug=False, cache_url="memcached://cache.invalid")

    def test_malformed_cache_urls_fail_without_exposing_the_value(self):
        for cache_url in (
            "redis://",
            "rediss://cache.invalid:99999/0",
            "redis://cache.invalid:",
        ):
            with self.subTest(cache_url=cache_url), self.assertRaisesRegex(
                RuntimeError,
                "CACHE_URL",
            ):
                build_cache_settings(debug=False, cache_url=cache_url)

    def test_existing_throttle_rates_are_unchanged(self):
        rates = settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]
        self.assertEqual(rates["anon"], "240/min")
        self.assertEqual(rates["user"], "480/min")
        self.assertEqual(
            rates["public_gis"],
            "45/min",
        )
        self.assertEqual(
            rates["auth_login"],
            "5/min",
        )
        self.assertEqual(
            rates["auth_refresh"],
            "20/min",
        )
        self.assertEqual(
            rates["admin_password_reset"],
            "3/min",
        )
        self.assertEqual(
            rates["admin_emergency_recovery"],
            "3/min",
        )

    def test_every_throttle_class_uses_the_default_cache(self):
        throttle_classes = (
            CacheFailureSafeAnonRateThrottle,
            AuthenticatedUserRateThrottle,
            CacheFailureSafeScopedRateThrottle,
            PublicGisRateThrottle,
            AdminTargetPasswordResetThrottle,
        )

        for throttle_class in throttle_classes:
            with self.subTest(throttle_class=throttle_class.__name__):
                self.assertIs(throttle_class.cache, cache)

    def test_default_throttles_are_the_cache_failure_safe_classes(self):
        self.assertEqual(
            api_settings.DEFAULT_THROTTLE_CLASSES,
            [
                CacheFailureSafeAnonRateThrottle,
                AuthenticatedUserRateThrottle,
            ],
        )

    def test_throttle_keys_do_not_contain_secrets_or_authorization(self):
        request = APIRequestFactory().get(
            "/",
            HTTP_AUTHORIZATION="Bearer fake-jwt-marker",
        )
        authenticated_user = SimpleNamespace(
            is_authenticated=True,
            pk="safe-user-id",
        )
        request.user = SimpleNamespace(is_authenticated=False)
        anonymous_view = SimpleNamespace(throttle_scope="public_gis")
        throttle_cases = (
            (CacheFailureSafeAnonRateThrottle(), "anon", anonymous_view),
            (
                CacheFailureSafeScopedRateThrottle(),
                "auth_login",
                SimpleNamespace(throttle_scope="auth_login"),
            ),
            (
                PublicGisRateThrottle(),
                "public_gis",
                SimpleNamespace(throttle_scope="public_gis"),
            ),
        )
        forbidden_values = (
            "fake-jwt-marker",
            "password-marker",
            "recovery-key-marker",
            "otp-marker",
            "Authorization",
        )

        for throttle, scope, view in throttle_cases:
            throttle.scope = scope
            key = throttle.get_cache_key(request, view)
            self.assertIsNotNone(key)
            for value in forbidden_values:
                self.assertNotIn(value, key)

        request.user = authenticated_user
        user_key = AuthenticatedUserRateThrottle().get_cache_key(request, None)
        self.assertIn("safe-user-id", user_key)
        for value in forbidden_values:
            self.assertNotIn(value, user_key)

    def test_redis_cache_failure_returns_generic_503_and_health_stays_available(
        self,
    ):
        from redis.exceptions import ConnectionError
        from rest_framework.test import APIClient

        client = APIClient()
        with patch.object(CacheFailureSafeAnonRateThrottle, "cache") as throttle_cache:
            throttle_cache.get.side_effect = ConnectionError(
                "private-cache-host-and-credential"
            )
            limited = client.get(reverse("public-system-settings"))
            health = client.get(reverse("health"))

        self.assertEqual(limited.status_code, 503)
        self.assertEqual(
            limited.json()["detail"],
            "Request limiting is temporarily unavailable.",
        )
        self.assertNotIn("private-cache-host-and-credential", limited.content.decode())
        self.assertEqual(health.status_code, 200)


class CacheTimeoutBehaviorTests(SimpleTestCase):
    def test_throttle_uses_the_configured_window_as_cache_timeout(self):
        from rest_framework.test import APIClient

        with (
            patch.object(
                CacheFailureSafeAnonRateThrottle,
                "THROTTLE_RATES",
                {"anon": "2/min"},
            ),
            patch.object(CacheFailureSafeAnonRateThrottle, "cache") as throttle_cache,
            patch(
                "apps.api.system_settings._ensure_default_settings",
                return_value={"publicMap": {}},
            ),
        ):
            throttle_cache.get.return_value = []
            APIClient().get(reverse("public-system-settings"))

        self.assertEqual(throttle_cache.set.call_args.args[2], 60)
