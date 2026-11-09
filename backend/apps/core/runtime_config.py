from email.utils import parseaddr
from ipaddress import ip_address
import re
from urllib.parse import parse_qs, unquote, urlsplit

from django.core.exceptions import ValidationError
from django.core.validators import validate_email


_TRUE_VALUES = {"1", "true", "yes", "on"}
_FALSE_VALUES = {"0", "false", "no", "off"}
_DATABASE_URL_SCHEMES = {"postgres", "postgresql"}
_CONSOLE_EMAIL_BACKEND = "django.core.mail.backends.console.EmailBackend"
_SMTP_EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"
_POSTGRES_SSL_MODES = {
    "disable",
    "allow",
    "prefer",
    "require",
    "verify-ca",
    "verify-full",
}
_HOST_LABEL = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")


def parse_bool(name, value, *, default=False):
    if value is None:
        return default
    normalized = value.strip().lower()
    if normalized in _TRUE_VALUES:
        return True
    if normalized in _FALSE_VALUES:
        return False
    raise RuntimeError(f"{name} must be a boolean value.")


def parse_int(name, value, *, default, minimum=1, maximum=None):
    raw_value = str(default) if value is None or value == "" else str(value)
    try:
        parsed = int(raw_value)
    except (TypeError, ValueError) as exc:
        raise RuntimeError(f"{name} must be an integer.") from exc
    if parsed < minimum or (maximum is not None and parsed > maximum):
        bounds = f"between {minimum} and {maximum}" if maximum else f"at least {minimum}"
        raise RuntimeError(f"{name} must be {bounds}.")
    return parsed


def build_email_settings(env, *, debug):
    backend = env.get("EMAIL_BACKEND", "").strip()
    if not backend:
        if debug:
            backend = _CONSOLE_EMAIL_BACKEND
        else:
            raise RuntimeError("EMAIL_BACKEND is required in production.")

    if not debug and backend != _SMTP_EMAIL_BACKEND:
        if backend == _CONSOLE_EMAIL_BACKEND:
            raise RuntimeError(
                "EMAIL_BACKEND cannot use the console backend in production."
            )
        raise RuntimeError(
            "EMAIL_BACKEND must use Django's SMTP backend in production."
        )

    host = env.get("EMAIL_HOST", "").strip()
    host_user = env.get("EMAIL_HOST_USER", "").strip()
    host_password = env.get("EMAIL_HOST_PASSWORD", "")
    sender = env.get("DEFAULT_FROM_EMAIL", "").strip()
    tls = parse_bool("EMAIL_USE_TLS", env.get("EMAIL_USE_TLS"), default=False)
    ssl = parse_bool("EMAIL_USE_SSL", env.get("EMAIL_USE_SSL"), default=False)
    if tls and ssl:
        raise RuntimeError("EMAIL_USE_TLS and EMAIL_USE_SSL cannot both be enabled.")

    port_value = env.get("EMAIL_PORT")
    port = parse_int(
        "EMAIL_PORT",
        port_value,
        default=587,
        minimum=1,
        maximum=65535,
    )
    timeout = parse_int(
        "EMAIL_TIMEOUT",
        env.get("EMAIL_TIMEOUT"),
        default=10,
        minimum=1,
        maximum=120,
    )

    if not debug:
        required = [
            name
            for name, value in (
                ("EMAIL_HOST", host),
                ("EMAIL_PORT", port_value.strip() if port_value else ""),
                ("EMAIL_HOST_USER", host_user),
                ("EMAIL_HOST_PASSWORD", host_password.strip()),
                ("DEFAULT_FROM_EMAIL", sender),
            )
            if not value
        ]
        if required:
            raise RuntimeError(
                "Production SMTP configuration is missing required values: "
                + ", ".join(required)
                + "."
            )
        if any(character.isspace() for character in host) or any(
            character in host for character in "/?#@"
        ):
            raise RuntimeError("EMAIL_HOST must be a hostname or IP address.")
        if not tls and not ssl:
            raise RuntimeError(
                "Production SMTP requires EMAIL_USE_TLS=true or EMAIL_USE_SSL=true."
            )
        _validate_production_sender(sender)

    return {
        "EMAIL_BACKEND": backend,
        "EMAIL_HOST": host,
        "EMAIL_PORT": port,
        "EMAIL_HOST_USER": host_user,
        "EMAIL_HOST_PASSWORD": host_password,
        "EMAIL_USE_TLS": tls,
        "EMAIL_USE_SSL": ssl,
        "EMAIL_TIMEOUT": timeout,
        "DEFAULT_FROM_EMAIL": sender or "noreply@localhost",
    }


def _validate_production_sender(sender):
    _display_name, address = parseaddr(sender)
    try:
        if not address:
            raise ValidationError("Sender address is missing.")
        validate_email(address)
    except ValidationError as exc:
        raise RuntimeError(
            "DEFAULT_FROM_EMAIL must contain a valid sender email address."
        ) from exc


def env_list(name, env, *, default=""):
    value = env.get(name, default)
    return [item.strip() for item in value.split(",") if item.strip()]


def development_lan_host(env):
    value = env.get("DEV_LAN_HOST", "").strip()
    if not value:
        return None
    try:
        address = ip_address(value)
    except ValueError as exc:
        raise RuntimeError("DEV_LAN_HOST must be a private IPv4 address.") from exc
    if (
        address.version != 4
        or not address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
        or address.is_unspecified
        or address.is_reserved
    ):
        raise RuntimeError("DEV_LAN_HOST must be a private IPv4 address.")
    return str(address)


def validate_allowed_hosts(hosts, *, production):
    if production and not hosts:
        raise RuntimeError(
            "Configure DJANGO_ALLOWED_HOSTS or the Render-provided "
            "RENDER_EXTERNAL_HOSTNAME."
        )
    for host in hosts:
        candidate = host
        if (
            not candidate
            or candidate != candidate.strip()
            or candidate.startswith(".")
            or candidate.endswith(".")
            or candidate.endswith(":")
            or "*" in candidate
            or "://" in candidate
            or any(character in candidate for character in "/?#@")
        ):
            raise RuntimeError(
                "DJANGO_ALLOWED_HOSTS must contain hostnames only; wildcards are not allowed."
            )
        try:
            parsed = urlsplit(f"//{candidate}")
            hostname = parsed.hostname
            port = parsed.port
        except ValueError as exc:
            raise RuntimeError("DJANGO_ALLOWED_HOSTS contains an invalid hostname.") from exc
        if (
            not hostname
            or parsed.netloc != candidate
            or parsed.username
            or parsed.password
            or port is not None
        ):
            raise RuntimeError(
                "DJANGO_ALLOWED_HOSTS must contain hostnames without ports or credentials."
            )
        try:
            ip_address(hostname)
        except ValueError:
            if (
                ":" in hostname
                or len(hostname) > 253
                or any(not _HOST_LABEL.fullmatch(label) for label in hostname.split("."))
            ):
                raise RuntimeError("DJANGO_ALLOWED_HOSTS contains an invalid hostname.")
    return hosts


def validate_origins(name, origins, *, production):
    for origin in origins:
        try:
            parsed = urlsplit(origin)
            hostname = parsed.hostname
            parsed.port
        except ValueError as exc:
            raise RuntimeError(f"{name} contains an invalid origin.") from exc
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or not hostname
            or parsed.username
            or parsed.password
            or parsed.path
            or parsed.query
            or parsed.fragment
            or "*" in parsed.netloc
            or (production and parsed.scheme != "https")
        ):
            raise RuntimeError(
                f"{name} must contain explicit {'HTTPS ' if production else ''}origins without paths or wildcards."
            )
    return origins


def validate_production_environment(env):
    secret_key = env.get("DJANGO_SECRET_KEY", "").strip()
    if secret_key and len(secret_key) < 50:
        raise RuntimeError("DJANGO_SECRET_KEY must be at least 50 characters in production.")

    required = [
        name
        for name in (
            "DJANGO_SECRET_KEY",
            "CACHE_URL",
            "EMERGENCY_RECOVERY_KEY_HASH",
            "CORS_ALLOWED_ORIGINS",
            # Base URL of the React app, used in researcher/Admin email links.
            "FRONTEND_BASE_URL",
        )
        if not env.get(name, "").strip()
    ]
    if not env.get("RENDER_EXTERNAL_HOSTNAME", "").strip() and not env_list(
        "DJANGO_ALLOWED_HOSTS", env
    ):
        required.append("DJANGO_ALLOWED_HOSTS or RENDER_EXTERNAL_HOSTNAME")
    if not env.get("DATABASE_URL", "").strip():
        required.extend(
            name
            for name in ("DB_NAME", "DB_USER", "DB_PASSWORD", "DB_HOST")
            if not env.get(name, "").strip()
        )
    if required:
        raise RuntimeError(
            "Production configuration is missing required values: "
            + ", ".join(required)
            + "."
        )


def build_security_settings(*, debug, hsts_seconds=3600):
    if debug:
        return {
            "SECURE_SSL_REDIRECT": False,
            "SESSION_COOKIE_SECURE": False,
            "CSRF_COOKIE_SECURE": False,
            "USE_X_FORWARDED_HOST": False,
        }
    return {
        "SECURE_PROXY_SSL_HEADER": ("HTTP_X_FORWARDED_PROTO", "https"),
        "SECURE_SSL_REDIRECT": True,
        "SESSION_COOKIE_SECURE": True,
        "CSRF_COOKIE_SECURE": True,
        "SECURE_HSTS_SECONDS": hsts_seconds,
        "SECURE_HSTS_INCLUDE_SUBDOMAINS": False,
        "SECURE_HSTS_PRELOAD": False,
        "SECURE_REDIRECT_EXEMPT": [r"^api/v1/health/$"],
        "USE_X_FORWARDED_HOST": False,
    }


def build_database_settings(env, *, debug):
    conn_max_age = parse_int(
        "DB_CONN_MAX_AGE",
        env.get("DB_CONN_MAX_AGE"),
        default=60,
        minimum=0,
    )
    connect_timeout = parse_int(
        "DB_CONNECT_TIMEOUT_SECONDS",
        env.get("DB_CONNECT_TIMEOUT_SECONDS"),
        default=5,
    )
    statement_timeout = parse_int(
        "DB_STATEMENT_TIMEOUT_MS",
        env.get("DB_STATEMENT_TIMEOUT_MS"),
        default=0 if debug else 30_000,
        minimum=0,
    )
    if not debug and statement_timeout == 0:
        raise RuntimeError("DB_STATEMENT_TIMEOUT_MS must be greater than zero in production.")

    options = {
        "connect_timeout": connect_timeout,
        "options": f"-c statement_timeout={statement_timeout}",
    }
    database_url = env.get("DATABASE_URL", "").strip()
    if database_url:
        try:
            parsed = urlsplit(database_url)
            query = parse_qs(parsed.query, strict_parsing=True)
            if (
                parsed.scheme not in _DATABASE_URL_SCHEMES
                or not parsed.hostname
                or not parsed.username
                or not parsed.password
                or not parsed.path.strip("/")
                or set(query) - {"sslmode"}
                or parsed.fragment
                or parsed.netloc.endswith(":")
            ):
                raise ValueError
            if "sslmode" in query:
                sslmode = query["sslmode"]
                if len(sslmode) != 1 or sslmode[0] not in _POSTGRES_SSL_MODES:
                    raise ValueError
            port = parsed.port or 5432
        except (ValueError, TypeError) as exc:
            raise RuntimeError("DATABASE_URL must be a valid PostgreSQL connection URL.") from exc

        if "sslmode" in query:
            options["sslmode"] = query["sslmode"][0]
        name = unquote(parsed.path.lstrip("/"))
        user = unquote(parsed.username)
        password = unquote(parsed.password)
        host = parsed.hostname
    else:
        name = env.get("DB_NAME", "ppc_mpa" if debug else "").strip()
        user = env.get("DB_USER", "postgres" if debug else "").strip()
        password = env.get("DB_PASSWORD", "")
        host = env.get("DB_HOST", "127.0.0.1" if debug else "").strip()
        port = parse_int(
            "DB_PORT",
            env.get("DB_PORT"),
            default=5432,
            maximum=65535,
        )
        if not debug and not all((name, user, password, host)):
            raise RuntimeError(
                "Production database configuration requires DATABASE_URL or "
                "DB_NAME, DB_USER, DB_PASSWORD, and DB_HOST."
            )

    return {
        "ENGINE": "django.contrib.gis.db.backends.postgis",
        "NAME": name,
        "USER": user,
        "PASSWORD": password,
        "HOST": host,
        "PORT": port,
        "CONN_MAX_AGE": conn_max_age,
        "CONN_HEALTH_CHECKS": True,
        "OPTIONS": options,
    }


def build_gunicorn_config(env):
    port = parse_int("PORT", env.get("PORT"), default=8000, maximum=65535)
    if env.get("RENDER", "").lower() == "true" and not env.get("PORT", "").strip():
        raise RuntimeError("PORT must be configured on Render.")
    return {
        "bind": f"0.0.0.0:{port}",
        "workers": parse_int(
            "WEB_CONCURRENCY", env.get("WEB_CONCURRENCY"), default=2, maximum=32
        ),
        "worker_class": "sync",
        "timeout": parse_int(
            "GUNICORN_TIMEOUT", env.get("GUNICORN_TIMEOUT"), default=60, maximum=600
        ),
        "graceful_timeout": parse_int(
            "GUNICORN_GRACEFUL_TIMEOUT",
            env.get("GUNICORN_GRACEFUL_TIMEOUT"),
            default=30,
            maximum=600,
        ),
        "keepalive": parse_int(
            "GUNICORN_KEEPALIVE",
            env.get("GUNICORN_KEEPALIVE"),
            default=5,
            maximum=120,
        ),
        "accesslog": "-",
        "errorlog": "-",
        "capture_output": True,
        "access_log_format": '%(h)s %(m)s %(U)s %(s)s %(L)s',
    }
