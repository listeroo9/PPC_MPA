from django.core.exceptions import DisallowedHost
from django.test import Client, RequestFactory, SimpleTestCase, override_settings

from apps.core.runtime_config import (
    build_email_settings,
    build_database_settings,
    build_gunicorn_config,
    build_security_settings,
    development_lan_host,
    parse_int,
    validate_allowed_hosts,
    validate_origins,
    validate_production_environment,
)


class EmailRuntimeConfigurationTests(SimpleTestCase):
    def test_development_defaults_to_console_without_smtp_credentials(self):
        config = build_email_settings({}, debug=True)

        self.assertEqual(
            config["EMAIL_BACKEND"],
            "django.core.mail.backends.console.EmailBackend",
        )
        self.assertEqual(config["DEFAULT_FROM_EMAIL"], "noreply@localhost")
        self.assertFalse(config["EMAIL_USE_TLS"])
        self.assertFalse(config["EMAIL_USE_SSL"])
        self.assertEqual(config["EMAIL_TIMEOUT"], 10)

    def test_development_parses_boolean_and_numeric_smtp_overrides(self):
        config = build_email_settings(
            {
                "EMAIL_USE_TLS": "false",
                "EMAIL_USE_SSL": "true",
                "EMAIL_PORT": "465",
                "EMAIL_TIMEOUT": "8",
            },
            debug=True,
        )

        self.assertFalse(config["EMAIL_USE_TLS"])
        self.assertTrue(config["EMAIL_USE_SSL"])
        self.assertEqual(config["EMAIL_PORT"], 465)
        self.assertEqual(config["EMAIL_TIMEOUT"], 8)

    def test_valid_production_smtp_configuration_uses_secure_transport(self):
        config = build_email_settings(
            {
                "EMAIL_BACKEND": "django.core.mail.backends.smtp.EmailBackend",
                "EMAIL_HOST": "smtp.provider.example",
                "EMAIL_PORT": "587",
                "EMAIL_HOST_USER": "smtp-user",
                "EMAIL_HOST_PASSWORD": "private-password",
                "EMAIL_USE_TLS": "true",
                "EMAIL_USE_SSL": "false",
                "DEFAULT_FROM_EMAIL": "MPA System <no-reply@example.com>",
                "EMAIL_TIMEOUT": "10",
            },
            debug=False,
        )

        self.assertEqual(config["EMAIL_HOST"], "smtp.provider.example")
        self.assertEqual(config["EMAIL_PORT"], 587)
        self.assertEqual(config["EMAIL_HOST_USER"], "smtp-user")
        self.assertEqual(config["EMAIL_HOST_PASSWORD"], "private-password")
        self.assertTrue(config["EMAIL_USE_TLS"])
        self.assertFalse(config["EMAIL_USE_SSL"])
        self.assertEqual(config["DEFAULT_FROM_EMAIL"], "MPA System <no-reply@example.com>")
        self.assertEqual(config["EMAIL_TIMEOUT"], 10)

    def test_production_requires_smtp_backend_and_transport_values(self):
        valid = {
            "EMAIL_BACKEND": "django.core.mail.backends.smtp.EmailBackend",
            "EMAIL_HOST": "smtp.provider.example",
            "EMAIL_PORT": "587",
            "EMAIL_HOST_USER": "smtp-user",
            "EMAIL_HOST_PASSWORD": "private-password",
            "EMAIL_USE_TLS": "true",
            "DEFAULT_FROM_EMAIL": "no-reply@example.com",
        }
        cases = (
            (
                {
                    **valid,
                    "EMAIL_BACKEND": "django.core.mail.backends.console.EmailBackend",
                },
                "console",
            ),
            ({key: value for key, value in valid.items() if key != "EMAIL_HOST"}, "EMAIL_HOST"),
            (
                {key: value for key, value in valid.items() if key != "EMAIL_PORT"},
                "EMAIL_PORT",
            ),
            (
                {key: value for key, value in valid.items() if key != "EMAIL_HOST_USER"},
                "EMAIL_HOST_USER",
            ),
            (
                {
                    key: value
                    for key, value in valid.items()
                    if key != "EMAIL_HOST_PASSWORD"
                },
                "EMAIL_HOST_PASSWORD",
            ),
            (
                {
                    key: value
                    for key, value in valid.items()
                    if key != "DEFAULT_FROM_EMAIL"
                },
                "DEFAULT_FROM_EMAIL",
            ),
            (
                {key: value for key, value in valid.items() if key != "EMAIL_BACKEND"},
                "EMAIL_BACKEND",
            ),
        )

        for env, expected in cases:
            with self.subTest(expected=expected), self.assertRaises(RuntimeError) as raised:
                build_email_settings(env, debug=False)
            self.assertIn(expected, str(raised.exception))
            self.assertNotIn("private-password", str(raised.exception))

    def test_production_requires_encryption_and_rejects_both_tls_modes(self):
        config = {
            "EMAIL_BACKEND": "django.core.mail.backends.smtp.EmailBackend",
            "EMAIL_HOST": "smtp.provider.example",
            "EMAIL_PORT": "587",
            "EMAIL_HOST_USER": "smtp-user",
            "EMAIL_HOST_PASSWORD": "private-password",
            "DEFAULT_FROM_EMAIL": "no-reply@example.com",
        }

        with self.assertRaisesRegex(RuntimeError, "requires EMAIL_USE_TLS"):
            build_email_settings(
                {**config, "EMAIL_USE_TLS": "false", "EMAIL_USE_SSL": "false"},
                debug=False,
            )
        with self.assertRaisesRegex(RuntimeError, "cannot both be enabled"):
            build_email_settings(
                {**config, "EMAIL_USE_TLS": "true", "EMAIL_USE_SSL": "true"},
                debug=False,
            )

    def test_invalid_port_timeout_boolean_sender_and_host_are_rejected(self):
        config = {
            "EMAIL_BACKEND": "django.core.mail.backends.smtp.EmailBackend",
            "EMAIL_HOST": "smtp.provider.example",
            "EMAIL_PORT": "587",
            "EMAIL_HOST_USER": "smtp-user",
            "EMAIL_HOST_PASSWORD": "private-password",
            "EMAIL_USE_TLS": "true",
            "DEFAULT_FROM_EMAIL": "no-reply@example.com",
        }
        invalid_cases = (
            ({**config, "EMAIL_PORT": "not-a-port"}, "EMAIL_PORT must be an integer"),
            ({**config, "EMAIL_PORT": "0"}, "EMAIL_PORT must be between"),
            ({**config, "EMAIL_PORT": "65536"}, "EMAIL_PORT must be between"),
            ({**config, "EMAIL_TIMEOUT": "121"}, "EMAIL_TIMEOUT must be between"),
            (
                {**config, "EMAIL_USE_TLS": "sometimes"},
                "EMAIL_USE_TLS must be a boolean",
            ),
            ({**config, "DEFAULT_FROM_EMAIL": "not-an-address"}, "valid sender email"),
            ({**config, "EMAIL_HOST": "smtp.example/path"}, "EMAIL_HOST must be"),
        )

        for env, expected in invalid_cases:
            with self.subTest(expected=expected), self.assertRaises(RuntimeError) as raised:
                build_email_settings(env, debug=False)
            self.assertIn(expected, str(raised.exception))
            self.assertNotIn("private-password", str(raised.exception))


class ProductionEnvironmentValidationTests(SimpleTestCase):
    def test_production_requires_secret_hosts_database_cache_and_recovery_key(self):
        with self.assertRaises(RuntimeError) as raised:
            validate_production_environment({})

        message = str(raised.exception)
        for name in (
            "DJANGO_SECRET_KEY",
            "CACHE_URL",
            "EMERGENCY_RECOVERY_KEY_HASH",
            "CORS_ALLOWED_ORIGINS",
            "FRONTEND_BASE_URL",
            "DJANGO_ALLOWED_HOSTS",
            "DB_NAME",
            "DB_USER",
            "DB_PASSWORD",
            "DB_HOST",
        ):
            self.assertIn(name, message)
        self.assertNotIn("private-value", message)


class ProductionEnvironmentValidationTests(SimpleTestCase):
    def test_production_secret_must_meet_minimum_length_without_echoing_value(self):
        with self.assertRaisesRegex(RuntimeError, "at least 50 characters"):
            validate_production_environment({"DJANGO_SECRET_KEY": "non-secret"})

    def test_render_hostname_and_explicit_custom_host_are_accepted(self):
        hosts = validate_allowed_hosts(
            ["api.example.invalid", "project-name.onrender.com"],
            production=True,
        )

        self.assertEqual(len(hosts), 2)

    def test_host_wildcards_schemes_ports_and_credentials_are_rejected(self):
        for host in (
            "*",
            "*.example.invalid",
            ".example.invalid",
            "https://api.example.invalid",
            "api.example.invalid:443",
            "api.example.invalid:",
            "api..example.invalid",
            " api.example.invalid",
        ):
            with self.subTest(host=host), self.assertRaises(RuntimeError):
                validate_allowed_hosts([host], production=True)

    def test_production_origins_require_https_and_no_wildcards(self):
        self.assertEqual(
            validate_origins(
                "CORS_ALLOWED_ORIGINS",
                ["https://frontend.example.invalid"],
                production=True,
            ),
            ["https://frontend.example.invalid"],
        )
        for origin in (
            "http://frontend.example.invalid",
            "https://*.example.invalid",
            "https://frontend.example.invalid/path",
            "https://frontend.example.invalid/",
        ):
            with self.subTest(origin=origin), self.assertRaises(RuntimeError):
                validate_origins(
                    "CORS_ALLOWED_ORIGINS",
                    [origin],
                    production=True,
                )

    def test_development_origins_can_use_local_http(self):
        self.assertEqual(
            validate_origins(
                "CORS_ALLOWED_ORIGINS",
                ["http://localhost:5173"],
                production=False,
            ),
            ["http://localhost:5173"],
        )

    def test_numeric_configuration_rejects_invalid_values_without_echoing_them(self):
        with self.assertRaisesRegex(RuntimeError, "DB_STATEMENT_TIMEOUT_MS"):
            parse_int("DB_STATEMENT_TIMEOUT_MS", "not-a-number", default=30_000)

    def test_debug_security_does_not_redirect_or_trust_forwarded_headers(self):
        config = build_security_settings(debug=True)

        self.assertFalse(config["SECURE_SSL_REDIRECT"])
        self.assertFalse(config["SESSION_COOKIE_SECURE"])
        self.assertFalse(config["CSRF_COOKIE_SECURE"])
        self.assertFalse(config["USE_X_FORWARDED_HOST"])
        request = RequestFactory().get("/", HTTP_X_FORWARDED_PROTO="https")
        self.assertFalse(request.is_secure())

    def test_production_security_trusts_only_forwarded_proto_and_uses_staged_hsts(self):
        config = build_security_settings(debug=False, hsts_seconds=3600)

        self.assertEqual(
            config["SECURE_PROXY_SSL_HEADER"],
            ("HTTP_X_FORWARDED_PROTO", "https"),
        )
        self.assertTrue(config["SECURE_SSL_REDIRECT"])
        self.assertTrue(config["SESSION_COOKIE_SECURE"])
        self.assertTrue(config["CSRF_COOKIE_SECURE"])
        self.assertEqual(config["SECURE_HSTS_SECONDS"], 3600)
        self.assertFalse(config["SECURE_HSTS_INCLUDE_SUBDOMAINS"])
        self.assertFalse(config["SECURE_HSTS_PRELOAD"])
        self.assertFalse(config["USE_X_FORWARDED_HOST"])

        request = RequestFactory().get("/", HTTP_X_FORWARDED_PROTO="https")
        with override_settings(SECURE_PROXY_SSL_HEADER=config["SECURE_PROXY_SSL_HEADER"]):
            self.assertTrue(request.is_secure())
        with override_settings(SECURE_PROXY_SSL_HEADER=None):
            self.assertFalse(request.is_secure())

    def test_forwarded_host_is_ignored_and_allowed_hosts_still_apply(self):
        request = RequestFactory().get(
            "/",
            HTTP_HOST="api.example.invalid",
            HTTP_X_FORWARDED_HOST="attacker.example.invalid",
        )
        with override_settings(
            USE_X_FORWARDED_HOST=False,
            ALLOWED_HOSTS=["api.example.invalid"],
        ):
            self.assertEqual(request.get_host(), "api.example.invalid")

        invalid_request = RequestFactory().get(
            "/",
            HTTP_HOST="attacker.example.invalid",
        )
        with override_settings(
            USE_X_FORWARDED_HOST=False,
            ALLOWED_HOSTS=["api.example.invalid"],
        ), self.assertRaises(DisallowedHost):
            invalid_request.get_host()

    def test_liveness_check_is_not_redirected_while_http_redirect_remains_enabled(self):
        with override_settings(
            ALLOWED_HOSTS=["testserver"],
            SECURE_SSL_REDIRECT=True,
            SECURE_REDIRECT_EXEMPT=[r"^api/v1/health/$"],
        ):
            client = Client()
            health_response = client.get("/api/v1/health/")
            other_response = client.get("/api/v1/system-settings/public/")

        self.assertEqual(health_response.status_code, 200)
        self.assertEqual(other_response.status_code, 301)
        self.assertEqual(
            other_response["Location"],
            "https://testserver/api/v1/system-settings/public/",
        )


class DatabaseRuntimeConfigurationTests(SimpleTestCase):
    def test_database_url_uses_postgis_and_bounded_connection_options(self):
        config = build_database_settings(
            {
                "DATABASE_URL": "postgresql://db-user:p%40ss@db.internal:5432/mpa?sslmode=require",
                "DB_CONN_MAX_AGE": "60",
                "DB_CONNECT_TIMEOUT_SECONDS": "7",
                "DB_STATEMENT_TIMEOUT_MS": "45000",
            },
            debug=False,
        )

        self.assertEqual(config["ENGINE"], "django.contrib.gis.db.backends.postgis")
        self.assertEqual(config["NAME"], "mpa")
        self.assertEqual(config["USER"], "db-user")
        self.assertEqual(config["PASSWORD"], "p@ss")
        self.assertEqual(config["HOST"], "db.internal")
        self.assertEqual(config["PORT"], 5432)
        self.assertEqual(config["CONN_MAX_AGE"], 60)
        self.assertTrue(config["CONN_HEALTH_CHECKS"])
        self.assertEqual(config["OPTIONS"]["connect_timeout"], 7)
        self.assertEqual(config["OPTIONS"]["options"], "-c statement_timeout=45000")
        self.assertEqual(config["OPTIONS"]["sslmode"], "require")

    def test_db_fields_work_and_production_requires_statement_timeout(self):
        config = build_database_settings(
            {
                "DB_NAME": "mpa",
                "DB_USER": "app",
                "DB_PASSWORD": "test-only",
                "DB_HOST": "db.internal",
            },
            debug=False,
        )
        self.assertEqual(config["PORT"], 5432)
        self.assertEqual(config["OPTIONS"]["options"], "-c statement_timeout=30000")

        with self.assertRaisesRegex(RuntimeError, "DB_STATEMENT_TIMEOUT_MS"):
            build_database_settings(
                {
                    "DATABASE_URL": "postgres://user:pass@db.internal/mpa",
                    "DB_STATEMENT_TIMEOUT_MS": "0",
                },
                debug=False,
            )

    def test_connection_values_are_overridable_and_invalid_values_fail(self):
        config = build_database_settings(
            {
                "DB_NAME": "mpa",
                "DB_USER": "app",
                "DB_PASSWORD": "test-only",
                "DB_HOST": "localhost",
                "DB_CONN_MAX_AGE": "0",
                "DB_CONNECT_TIMEOUT_SECONDS": "9",
                "DB_STATEMENT_TIMEOUT_MS": "12000",
            },
            debug=True,
        )
        self.assertEqual(config["CONN_MAX_AGE"], 0)
        self.assertEqual(config["OPTIONS"]["connect_timeout"], 9)
        self.assertEqual(config["OPTIONS"]["options"], "-c statement_timeout=12000")

        with self.assertRaisesRegex(RuntimeError, "DB_CONNECT_TIMEOUT_SECONDS"):
            build_database_settings(
                {
                    "DATABASE_URL": "postgres://user:pass@db.internal/mpa",
                    "DB_CONNECT_TIMEOUT_SECONDS": "oops",
                },
                debug=False,
            )

    def test_invalid_database_url_does_not_echo_credentials(self):
        with self.assertRaisesRegex(RuntimeError, "DATABASE_URL") as raised:
            build_database_settings(
                {"DATABASE_URL": "postgres://private-user:private-password"},
                debug=False,
            )
        self.assertNotIn("private-password", str(raised.exception))

        for invalid_url in (
            "postgres://user:pass@db.internal: /mpa",
            "postgres://user:pass@db.internal:/mpa",
            "postgres://user:pass@db.internal/mpa#fragment",
        ):
            with self.subTest(database_url=invalid_url), self.assertRaisesRegex(
                RuntimeError,
                "DATABASE_URL",
            ):
                build_database_settings(
                    {"DATABASE_URL": invalid_url},
                    debug=False,
                )


class GunicornRuntimeConfigurationTests(SimpleTestCase):
    def test_defaults_are_conservative_and_bind_all_interfaces(self):
        config = build_gunicorn_config({})

        self.assertEqual(config["bind"], "0.0.0.0:8000")
        self.assertEqual(config["workers"], 2)
        self.assertEqual(config["worker_class"], "sync")
        self.assertEqual(config["timeout"], 60)
        self.assertEqual(config["graceful_timeout"], 30)
        self.assertEqual(config["keepalive"], 5)

    def test_render_port_and_server_limits_are_overridable(self):
        config = build_gunicorn_config(
            {
                "RENDER": "true",
                "PORT": "10000",
                "WEB_CONCURRENCY": "1",
                "GUNICORN_TIMEOUT": "75",
                "GUNICORN_GRACEFUL_TIMEOUT": "35",
                "GUNICORN_KEEPALIVE": "8",
            }
        )

        self.assertEqual(config["bind"], "0.0.0.0:10000")
        self.assertEqual(config["workers"], 1)
        self.assertEqual(config["timeout"], 75)
        self.assertEqual(config["graceful_timeout"], 35)
        self.assertEqual(config["keepalive"], 8)
        self.assertEqual(config["accesslog"], "-")
        self.assertEqual(config["errorlog"], "-")
        self.assertIn("%(U)s", config["access_log_format"])
        self.assertNotIn("%(r)s", config["access_log_format"])

    def test_render_requires_port_and_rejects_invalid_worker_values(self):
        with self.assertRaisesRegex(RuntimeError, "PORT"):
            build_gunicorn_config({"RENDER": "true"})
        with self.assertRaisesRegex(RuntimeError, "WEB_CONCURRENCY"):
            build_gunicorn_config({"WEB_CONCURRENCY": "0"})


class DevelopmentLanHostTests(SimpleTestCase):
    def test_accepts_a_private_ipv4_address_and_allows_it_to_be_unset(self):
        self.assertEqual(
            development_lan_host({"DEV_LAN_HOST": " 192.168.1.25 "}),
            "192.168.1.25",
        )
        self.assertIsNone(development_lan_host({}))
        self.assertIsNone(development_lan_host({"DEV_LAN_HOST": " "}))

    def test_rejects_non_private_or_non_ipv4_values(self):
        for value in (
            "localhost",
            "8.8.8.8",
            "127.0.0.1",
            "169.254.1.2",
            "192.168.1.25:8000",
            "fd00::1",
        ):
            with self.subTest(value=value), self.assertRaises(RuntimeError):
                development_lan_host({"DEV_LAN_HOST": value})
