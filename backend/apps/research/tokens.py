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


@dataclass(frozen=True)
class GeneratedResearchToken:
    prefix: str
    digest: str
    plaintext: str = field(repr=False)


def _hmac_key() -> bytes:
    base = getattr(settings, "RESEARCH_API_TOKEN_HMAC_KEY", "") or ""
    if not base:
        raise RuntimeError("RESEARCH_API_TOKEN_HMAC_KEY is not configured.")
    # Domain-separate the key so it is never used directly for another purpose.
    return hmac.new(base.encode("utf-8"), _KEY_DERIVATION_LABEL, hashlib.sha256).digest()


def digest_research_token(plaintext: str) -> str:
    return hmac.new(_hmac_key(), plaintext.encode("utf-8"), hashlib.sha256).hexdigest()


def generate_research_token() -> GeneratedResearchToken:
    prefix = secrets.token_hex(TOKEN_PREFIX_BYTES)
    secret = secrets.token_urlsafe(TOKEN_SECRET_BYTES)
    plaintext = f"{TOKEN_NAMESPACE}_{prefix}_{secret}"
    return GeneratedResearchToken(
        prefix=prefix,
        digest=digest_research_token(plaintext),
        plaintext=plaintext,
    )


def parse_research_token_prefix(raw_token: str) -> str | None:
    """Return the lookup prefix for a well-formed token, else None."""
    if not isinstance(raw_token, str):
        return None
    match = _TOKEN_PATTERN.match(raw_token)
    return match.group(1) if match else None


def looks_like_research_token(raw_token: bytes | str) -> bool:
    prefix = f"{TOKEN_NAMESPACE}_"
    if isinstance(raw_token, bytes):
        return raw_token.startswith(prefix.encode("ascii"))
    return isinstance(raw_token, str) and raw_token.startswith(prefix)


# Digest compared against when the prefix is unknown, so unknown-prefix and
# wrong-secret failures do comparable work.
def unknown_client_digest() -> str:
    return digest_research_token(f"{TOKEN_NAMESPACE}_unknown_client")
