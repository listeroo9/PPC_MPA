import os
from datetime import timedelta
from pathlib import Path

from dotenv import dotenv_values, load_dotenv

from apps.core.cache_config import build_cache_settings
from apps.core.runtime_config import (
    build_database_settings,
    build_email_settings,
    build_security_settings,
    development_lan_host,
    env_list,
    parse_bool,
    parse_int,
    validate_allowed_hosts,
    validate_origins,
    validate_production_environment,
)

BASE_DIR = Path(__file__).resolve().parent.parent
LOCAL_ENV_FILE = BASE_DIR / ".env"
configured_debug = os.getenv("DJANGO_DEBUG")
if configured_debug is None:
    configured_debug = dotenv_values(LOCAL_ENV_FILE).get("DJANGO_DEBUG")
if (configured_debug or "").strip().lower() in {"1", "true", "yes", "on"}:
    load_dotenv(LOCAL_ENV_FILE)

_native_gis_dll_directory = None
GDAL_LIBRARY_PATH = os.getenv("GDAL_LIBRARY_PATH") or None
GEOS_LIBRARY_PATH = os.getenv("GEOS_LIBRARY_PATH") or None
if os.name == "nt":
    native_gis_bin = os.getenv("POSTGRES_GIS_BIN_DIR", "").strip()
    if native_gis_bin:
        native_gis_path = Path(native_gis_bin)
        if not native_gis_path.is_dir():
            raise RuntimeError("POSTGRES_GIS_BIN_DIR must point to an existing directory.")
        _native_gis_dll_directory = os.add_dll_directory(str(native_gis_path))

        if not os.getenv("GDAL_LIBRARY_PATH"):
            gdal_libraries = sorted(native_gis_path.glob("libgdal-*.dll"))
            if gdal_libraries:
                GDAL_LIBRARY_PATH = str(gdal_libraries[0])

        if not os.getenv("GEOS_LIBRARY_PATH"):
            geos_library = native_gis_path / "libgeos_c.dll"
            if geos_library.is_file():
                GEOS_LIBRARY_PATH = str(geos_library)


SECRET_KEY = os.getenv("DJANGO_SECRET_KEY", "")
EMERGENCY_RECOVERY_KEY_HASH = os.getenv("EMERGENCY_RECOVERY_KEY_HASH", "").strip()
# Fernet key(s) for protected-authority TOTP secrets. Optional at startup; the crypto fails closed without a valid key.
AUTHORITY_TOTP_ENCRYPTION_KEY = os.getenv("AUTHORITY_TOTP_ENCRYPTION_KEY", "").strip()
DEBUG = parse_bool("DJANGO_DEBUG", os.getenv("DJANGO_DEBUG"), default=False)
if not DEBUG:
    validate_production_environment(os.environ)

ALLOWED_HOSTS = env_list(
    "DJANGO_ALLOWED_HOSTS",
    os.environ,
    default="localhost,127.0.0.1" if DEBUG else "",
)
DEV_LAN_HOST = development_lan_host(os.environ) if DEBUG else None
if DEV_LAN_HOST and DEV_LAN_HOST not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append(DEV_LAN_HOST)
if os.getenv("RENDER_EXTERNAL_HOSTNAME", "").strip():
    ALLOWED_HOSTS.append(os.environ["RENDER_EXTERNAL_HOSTNAME"].strip())
ALLOWED_HOSTS = validate_allowed_hosts(ALLOWED_HOSTS, production=not DEBUG)

if not SECRET_KEY:
    raise RuntimeError(
        "DJANGO_SECRET_KEY must be configured in the environment. "
        "backend/.env is loaded only when DJANGO_DEBUG=true."
    )

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "django.contrib.auth",
    "django.contrib.gis",
    "corsheaders",
    "rest_framework",
    "apps.core",
    "apps.domain",
    "apps.identity",
    "apps.api",
    "apps.research",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    # Phase 2D-D: outermost after security, so it sees every /api/ response (errors and early rejections included).
    "apps.core.middleware.ApiCachePolicyMiddleware",
    "apps.core.middleware.SlowRequestMonitorMiddleware",
    "apps.core.middleware.RequestSizeLimitMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"
TEST_RUNNER = "apps.core.test_runner.AuthoritativeSchemaDiscoverRunner"

TEMPLATES = []

DATABASES = {"default": build_database_settings(os.environ, debug=DEBUG)}

CACHES = build_cache_settings(
    debug=DEBUG,
    cache_url=os.getenv("CACHE_URL", ""),
)

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
_email_settings = build_email_settings(os.environ, debug=DEBUG)
EMAIL_BACKEND = _email_settings["EMAIL_BACKEND"]
EMAIL_HOST = _email_settings["EMAIL_HOST"]
EMAIL_PORT = _email_settings["EMAIL_PORT"]
EMAIL_HOST_USER = _email_settings["EMAIL_HOST_USER"]
EMAIL_HOST_PASSWORD = _email_settings["EMAIL_HOST_PASSWORD"]
EMAIL_USE_TLS = _email_settings["EMAIL_USE_TLS"]
EMAIL_USE_SSL = _email_settings["EMAIL_USE_SSL"]
EMAIL_TIMEOUT = _email_settings["EMAIL_TIMEOUT"]
DEFAULT_FROM_EMAIL = _email_settings["DEFAULT_FROM_EMAIL"]
LANGUAGE_CODE = "en-us"
TIME_ZONE = "Asia/Manila"
USE_I18N = True
USE_TZ = True

CORS_ALLOWED_ORIGINS = env_list(
    "CORS_ALLOWED_ORIGINS",
    os.environ,
    default="http://localhost:5173,http://127.0.0.1:5173" if DEBUG else "",
)
if DEV_LAN_HOST:
    dev_lan_origin = f"http://{DEV_LAN_HOST}:5173"
    if dev_lan_origin not in CORS_ALLOWED_ORIGINS:
        CORS_ALLOWED_ORIGINS.append(dev_lan_origin)
CORS_ALLOWED_ORIGINS = validate_origins(
    "CORS_ALLOWED_ORIGINS",
    CORS_ALLOWED_ORIGINS,
    production=not DEBUG,
)
# Origin of the React app, used to build links in emails (Admin request link,
# researcher claim link). Origin only: no path, query or fragment. HTTPS in production.
FRONTEND_BASE_URL = os.getenv("FRONTEND_BASE_URL", "").strip().rstrip("/")
if not FRONTEND_BASE_URL and DEBUG:
    FRONTEND_BASE_URL = "http://localhost:5173"
if FRONTEND_BASE_URL:
    validate_origins("FRONTEND_BASE_URL", [FRONTEND_BASE_URL], production=not DEBUG)

CSRF_TRUSTED_ORIGINS = validate_origins(
    "CSRF_TRUSTED_ORIGINS",
    env_list(
        "CSRF_TRUSTED_ORIGINS",
        os.environ,
        default="http://localhost:5173,http://127.0.0.1:5173" if DEBUG else "",
    ),
    production=not DEBUG,
)
CORS_ALLOW_ALL_ORIGINS = False
CORS_ALLOW_CREDENTIALS = False
# Phase 2C-G1: allowed origins (above) may READ Retry-After on 429 answers so the portal can show
# the real wait. Exposes one response header only; no origin, method or credential change.
CORS_EXPOSE_HEADERS = ["Retry-After"]
USE_X_FORWARDED_HOST = False

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "apps.identity.authentication.DomainUserJWTAuthentication"
    ],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["apps.core.parsers.BoundedJSONParser"],
    "EXCEPTION_HANDLER": "apps.core.exception_handler.custom_exception_handler",
    "UNAUTHENTICATED_USER": None,
    # DRF 3.18 changed nested list errors to a dictionary. The API and the frontend keep the list format.
    # Deprecated upstream and removed in DRF 3.20: migrate first (README, "Dependency security").
    "LIST_SERIALIZER_ERRORS_AS_DICT": False,
    "NUM_PROXIES": 0,
    "DEFAULT_THROTTLE_CLASSES": [
        "apps.core.throttles.CacheFailureSafeAnonRateThrottle",
        "apps.core.throttles.AuthenticatedUserRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        "anon": os.getenv("API_ANON_RATE", "240/min"),
        "user": os.getenv("API_USER_RATE", "480/min"),
        "public_gis": os.getenv("API_PUBLIC_GIS_RATE", "45/min"),
        "research_api": os.getenv("API_RESEARCH_RATE", "120/min"),
        "research_api_auth": os.getenv("API_RESEARCH_AUTH_RATE", "240/min"),
        # Anonymous research access workflow (per IP).
        "research_request_submit": os.getenv("RESEARCH_REQUEST_SUBMIT_RATE", "5/hour"),
        "research_claim_redeem": os.getenv("RESEARCH_CLAIM_REDEEM_RATE", "20/hour"),
        # Phase 2C-D (per IP): claim preview, request-status lookup, target catalog.
        "research_claim_preview": os.getenv("RESEARCH_CLAIM_PREVIEW_RATE", "30/hour"),
        "research_request_status": os.getenv("RESEARCH_REQUEST_STATUS_RATE", "20/hour"),
        "research_catalog": os.getenv("RESEARCH_CATALOG_RATE", "60/min"),
        "auth_login": os.getenv("LOGIN_THROTTLE_RATE", "5/min"),
        "auth_refresh": os.getenv("REFRESH_THROTTLE_RATE", "20/min"),
        "auth_mfa_verify": os.getenv("MFA_VERIFY_THROTTLE_RATE", "10/min"),
        "auth_mfa_resend": os.getenv("MFA_RESEND_THROTTLE_RATE", "5/min"),
        "auth_email_verify": os.getenv("EMAIL_VERIFY_THROTTLE_RATE", "10/min"),
        "auth_email_resend": os.getenv("EMAIL_RESEND_THROTTLE_RATE", "5/min"),
        "admin_emergency_recovery": os.getenv(
            "ADMIN_EMERGENCY_RECOVERY_THROTTLE_RATE", "3/min"
        ),
        "admin_password_reset": os.getenv(
            "ADMIN_PASSWORD_RESET_THROTTLE_RATE", "3/min"
        ),
        "admin_user_delete": os.getenv("ADMIN_USER_DELETE_THROTTLE_RATE", "3/min"),
        # Protected Authority enrollment (per signed-in user): emailing a code, and begin/confirm attempts.
        "authority_enrollment_challenge": os.getenv("AUTHORITY_ENROLLMENT_CHALLENGE_RATE", "5/hour"),
        "authority_enrollment": os.getenv("AUTHORITY_ENROLLMENT_RATE", "20/hour"),
        # Protected Authority nomination, cosign, cancel, accept and decline (per signed-in user).
        "authority_nomination": os.getenv("AUTHORITY_NOMINATION_RATE", "30/hour"),
        # Custom activity icons: Admin changes (per signed-in user) and the public image (per IP).
        "activity_icon_write": os.getenv("ACTIVITY_ICON_WRITE_RATE", "30/min"),
        "public_activity_icon": os.getenv("PUBLIC_ACTIVITY_ICON_RATE", "240/min"),
    },
}


def positive_int_setting(name, default):
    value = os.getenv(name, str(default))
    try:
        parsed = int(value)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be a positive integer.") from exc
    if parsed < 1:
        raise RuntimeError(f"{name} must be a positive integer.")
    return parsed


API_MAX_REQUEST_BYTES = positive_int_setting(
    "API_MAX_REQUEST_BYTES",
    2 * 1024 * 1024,
)
MAX_GEOMETRY_VERTICES = positive_int_setting(
    "MAX_GEOMETRY_VERTICES",
    50_000,
)
MAX_PUBLIC_INCIDENTS_PER_MPA = positive_int_setting(
    "MAX_PUBLIC_INCIDENTS_PER_MPA",
    100,
)
MFA_OTP_TTL_SECONDS = positive_int_setting(
    "MFA_OTP_TTL_SECONDS",
    300,
)
MFA_MAX_ATTEMPTS = positive_int_setting(
    "MFA_MAX_ATTEMPTS",
    5,
)
# Refresh-token replay protection (apps/identity/services.py). Presenting an already-rotated refresh token is ALWAYS refused and never
# issues credentials. Within this window after the rotation it is treated as legitimate concurrency (a duplicated tab, a retry after a
# lost response) and nothing else happens; after it, the login that token belonged to (its whole refresh family) is revoked.
REFRESH_REPLAY_GRACE_SECONDS = positive_int_setting("REFRESH_REPLAY_GRACE_SECONDS", 10)

MFA_RESEND_COOLDOWN_SECONDS = positive_int_setting(
    "MFA_RESEND_COOLDOWN_SECONDS",
    60,
)
MFA_CHALLENGE_MAX_LIFETIME_SECONDS = positive_int_setting(
    "MFA_CHALLENGE_MAX_LIFETIME_SECONDS",
    900,
)
EMAIL_VERIFICATION_OTP_TTL_SECONDS = positive_int_setting(
    "EMAIL_VERIFICATION_OTP_TTL_SECONDS",
    300,
)
EMAIL_VERIFICATION_MAX_ATTEMPTS = positive_int_setting(
    "EMAIL_VERIFICATION_MAX_ATTEMPTS",
    5,
)
EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS = positive_int_setting(
    "EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS",
    60,
)
SLOW_REQUEST_THRESHOLD_MS = positive_int_setting(
    "SLOW_REQUEST_THRESHOLD_MS",
    2000,
)
API_MAX_SEARCH_QUERY_LENGTH = positive_int_setting(
    "API_MAX_SEARCH_QUERY_LENGTH",
    200,
)
DATA_UPLOAD_MAX_MEMORY_SIZE = API_MAX_REQUEST_BYTES
FILE_UPLOAD_MAX_MEMORY_SIZE = API_MAX_REQUEST_BYTES
DATA_UPLOAD_MAX_NUMBER_FIELDS = 1000
DATA_UPLOAD_MAX_NUMBER_FILES = 10


SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(
        minutes=positive_int_setting("ACCESS_TOKEN_MINUTES", 10)
    ),
    "REFRESH_TOKEN_LIFETIME": timedelta(
        days=positive_int_setting("REFRESH_TOKEN_DAYS", 7)
    ),
    "SIGNING_KEY": os.getenv("JWT_SIGNING_KEY") or SECRET_KEY,
    "AUTH_HEADER_TYPES": ("Bearer",),
}

# Keyed digest for Research API tokens (HMAC-SHA256). Prefer a dedicated value;
# changing it invalidates every issued research credential.
RESEARCH_API_TOKEN_HMAC_KEY = os.getenv("RESEARCH_API_TOKEN_HMAC_KEY") or SECRET_KEY

# Research incident statistics: breakdowns (by severity / by status) are suppressed for any MPA/year row
# whose total is below this minimum bucket size. A privacy policy choice, not an external standard.
RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT = positive_int_setting(
    "RESEARCH_INCIDENT_MIN_BREAKDOWN_COUNT",
    5,
)

PUBLIC_MPA_CACHE_SECONDS = positive_int_setting(
    "PUBLIC_MPA_CACHE_SECONDS",
    600,
)
PUBLIC_SYSTEM_SETTINGS_CACHE_SECONDS = positive_int_setting(
    "PUBLIC_SYSTEM_SETTINGS_CACHE_SECONDS",
    60,
)

# New passwords only (see apps/identity/password_policy.py): length 8-64, a number, a special character, and not a common password.
# These validators are never run at login, so existing accounts and passwords are unaffected.
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "apps.identity.password_policy.PasswordPolicyValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
]

SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"
X_FRAME_OPTIONS = "DENY"
SECURE_HSTS_SECONDS = parse_int(
    "DJANGO_SECURE_HSTS_SECONDS",
    os.getenv("DJANGO_SECURE_HSTS_SECONDS"),
    default=3600,
    minimum=1,
    maximum=31_536_000,
) if not DEBUG else 0
globals().update(
    build_security_settings(
        debug=DEBUG,
        hsts_seconds=SECURE_HSTS_SECONDS,
    )
)

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "standard": {
            "format": "%(asctime)s %(levelname)s %(name)s %(message)s",
        },
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "formatter": "standard",
        },
    },
    "loggers": {
        "django.request": {
            "handlers": ["console"],
            "level": "WARNING",
            "propagate": False,
        },
        "django.security": {
            "handlers": ["console"],
            "level": "WARNING",
            "propagate": False,
        },
        "apps": {
            "handlers": ["console"],
            "level": "INFO",
            "propagate": False,
        },
    },
}
