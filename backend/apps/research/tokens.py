"""Research API token primitives.

Format:  ppcr_<prefix>_<secret>
- prefix: 12 lowercase hex chars (48 random bits) used only for lookup.
- secret: secrets.token_urlsafe(32) -> 43 URL-safe chars (256 random bits).

Only the prefix and a keyed HMAC-SHA256 digest of the *full* token are stored.
HMAC-SHA256 is used instead of PBKDF2/make_password because the secret already
carries 256 bits of entropy (no brute-force benefit from key stretching) and
verification runs on every API request.
"""

from dataclasses import dataclass, field
import hashlib
import hmac
import re
import secrets

from django.conf import settings

TOKEN_NAMESPACE = "ppcr"
TOKEN_PREFIX_BYTES = 6
TOKEN_SECRET_BYTES = 32
_TOKEN_PATTERN = re.compile(r"^ppcr_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$")
_KEY_DERIVATION_LABEL = b"ppc-mpa/research-api-token/v1"

# One-time claim secrets (Phase R4A) reuse the exact same machinery below with a
# DIFFERENT namespace and HMAC label, so a claim digest can never equal or
# validate as an API-token digest and vice versa.
CLAIM_NAMESPACE = "ppcc"
_CLAIM_PATTERN = re.compile(r"^ppcc_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$")
_CLAIM_KEY_DERIVATION_LABEL = b"ppc-mpa/research-claim-secret/v1"


# One-time request STATUS codes (Phase 2C-D): same machinery, third namespace and
# HMAC label, so a status code can never validate as a claim or an API token.
STATUS_NAMESPACE = "ppcs"
_STATUS_PATTERN = re.compile(r"^ppcs_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$")
_STATUS_KEY_DERIVATION_LABEL = b"ppc-mpa/research-request-status/v1"


@dataclass(frozen=True)
class GeneratedResearchToken:
    prefix: str
    digest: str
    plaintext: str = field(repr=False)


@dataclass(frozen=True)
class GeneratedClaimSecret:
    prefix: str
    digest: str
    plaintext: str = field(repr=False)


def _hmac_key(label: bytes = _KEY_DERIVATION_LABEL) -> bytes:
    base = getattr(settings, "RESEARCH_API_TOKEN_HMAC_KEY", "") or ""
    if not base:
        raise RuntimeError("RESEARCH_API_TOKEN_HMAC_KEY is not configured.")
    # Domain-separate the key so it is never used directly for another purpose.
    return hmac.new(base.encode("utf-8"), label, hashlib.sha256).digest()


def _digest(plaintext: str, label: bytes) -> str:
    return hmac.new(_hmac_key(label), plaintext.encode("utf-8"), hashlib.sha256).hexdigest()


def _generate(namespace: str, label: bytes) -> tuple[str, str, str]:
    prefix = secrets.token_hex(TOKEN_PREFIX_BYTES)
    secret = secrets.token_urlsafe(TOKEN_SECRET_BYTES)
    plaintext = f"{namespace}_{prefix}_{secret}"
    return prefix, plaintext, _digest(plaintext, label)


def _parse_prefix(raw: str, pattern: re.Pattern) -> str | None:
    if not isinstance(raw, str):
        return None
    match = pattern.match(raw)
    return match.group(1) if match else None


def digest_research_token(plaintext: str) -> str:
    return _digest(plaintext, _KEY_DERIVATION_LABEL)


def generate_research_token() -> GeneratedResearchToken:
    prefix, plaintext, digest = _generate(TOKEN_NAMESPACE, _KEY_DERIVATION_LABEL)
    return GeneratedResearchToken(prefix=prefix, digest=digest, plaintext=plaintext)


def parse_research_token_prefix(raw_token: str) -> str | None:
    """Return the lookup prefix for a well-formed token, else None."""
    return _parse_prefix(raw_token, _TOKEN_PATTERN)


def digest_claim_secret(plaintext: str) -> str:
    return _digest(plaintext, _CLAIM_KEY_DERIVATION_LABEL)


def generate_claim_secret() -> GeneratedClaimSecret:
    prefix, plaintext, digest = _generate(CLAIM_NAMESPACE, _CLAIM_KEY_DERIVATION_LABEL)
    return GeneratedClaimSecret(prefix=prefix, digest=digest, plaintext=plaintext)


def parse_claim_secret_prefix(raw_secret: str) -> str | None:
    """Return the lookup prefix for a well-formed claim secret, else None."""
    return _parse_prefix(raw_secret, _CLAIM_PATTERN)


def digest_status_code(plaintext: str) -> str:
    return _digest(plaintext, _STATUS_KEY_DERIVATION_LABEL)


def generate_status_code() -> GeneratedClaimSecret:
    prefix, plaintext, digest = _generate(STATUS_NAMESPACE, _STATUS_KEY_DERIVATION_LABEL)
    return GeneratedClaimSecret(prefix=prefix, digest=digest, plaintext=plaintext)


def parse_status_code_prefix(raw_code: str) -> str | None:
    return _parse_prefix(raw_code, _STATUS_PATTERN)


def unknown_status_digest() -> str:
    return digest_status_code(f"{STATUS_NAMESPACE}_unknown_request")


def looks_like_research_token(raw_token: bytes | str) -> bool:
    prefix = f"{TOKEN_NAMESPACE}_"
    if isinstance(raw_token, bytes):
        return raw_token.startswith(prefix.encode("ascii"))
    return isinstance(raw_token, str) and raw_token.startswith(prefix)


# Digest compared against when the prefix is unknown, so unknown-prefix and
# wrong-secret failures do comparable work.
def unknown_client_digest() -> str:
    return digest_research_token(f"{TOKEN_NAMESPACE}_unknown_client")


def unknown_claim_digest() -> str:
    return digest_claim_secret(f"{CLAIM_NAMESPACE}_unknown_claim")
