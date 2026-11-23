"""Encrypted TOTP security foundation for Protected Account Authority (Phase 3E-2A).

Scope: secret generation, authenticated encryption at rest, RFC 6238 verification, replay protection and
database-backed lockout on ``protected_authority_holders`` (migration 017). There are no endpoints, no
enrollment flow and no permission changes here; later phases call these functions.

Design
- Secrets are 160-bit random values, shown to the user once as base32 and stored only as a Fernet
  token (``cryptography``'s authenticated encryption; no custom cryptography). The encrypted payload
  also carries the holder id, so a token copied onto another holder's row fails to decrypt.
- Keys come only from ``settings.AUTHORITY_TOTP_ENCRYPTION_KEY`` (one or more comma-separated Fernet keys:
  the first encrypts, all decrypt, which allows rotation). A missing or malformed key fails closed.
- TOTP is the RFC 6238 construction over RFC 4226 HOTP (HMAC-SHA1 by default, 6 digits, 30 s step) using
  only the standard library. Clock drift of +/- 1 step is accepted; every candidate is compared in
  constant time and without early exit.
- Replay: a code is accepted only for a time-step greater than ``totp_last_counter``, updated under a
  ``SELECT ... FOR UPDATE`` row lock, so two simultaneous uses of one code cannot both succeed.
- Lockout: ``failed_attempts`` / ``locked_until`` on the holder row. While locked, no code is evaluated.
  When a lockout has expired, the next failure starts a NEW failure window (it counts as attempt 1), so one
  mistaken code after a lockout does not immediately lock again. ``totp_last_counter`` is independent of the
  lockout state and is never reset by it.

Transaction rule (fail closed): verification commits its own state (a failed attempt, a lockout, a
consumed counter). If it ran inside a caller's open transaction, a later rollback would silently undo
that state and defeat brute-force and replay protection, so ``verify_holder_totp`` REFUSES to run inside
an atomic block. Callers verify first (its own transaction), then perform the privileged operation.
If that operation then fails, the code stays consumed, which is the safe direction.

Nothing in this module logs, raises or returns a secret, a code, a key or a token.
"""

import base64
import hashlib
import hmac
import logging
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from urllib.parse import quote

from cryptography.fernet import Fernet, MultiFernet
from django.conf import settings
from django.db import connection, transaction
from django.utils import timezone

from apps.domain.models import ProtectedAuthorityHolder

logger = logging.getLogger("apps")

TOTP_DIGITS = 6
TOTP_STEP_SECONDS = 30
TOTP_DRIFT_STEPS = 1
MAX_DRIFT_STEPS = 2
SECRET_BYTES = 20
MIN_SECRET_BYTES = 16
MAX_SECRET_BYTES = 64
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_SECONDS = 900
FAILED_ATTEMPTS_CAP = 1_000
_PAYLOAD_VERSION = b"\x01"


class AuthorityTotpError(Exception):
    """Base class. Messages are fixed strings and never contain sensitive values."""


class AuthorityCryptoUnavailable(AuthorityTotpError):
    def __init__(self):
        super().__init__("Protected authority encryption is not configured correctly.")


class AuthoritySecretError(AuthorityTotpError):
    def __init__(self):
        super().__init__("The stored authority credential could not be read.")


class AuthorityTotpTransactionError(AuthorityTotpError):
    def __init__(self):
        super().__init__(
            "TOTP verification must run in its own transaction, not inside an open atomic block."
        )


@dataclass(frozen=True)
class TotpResult:
    ok: bool
    # ok | invalid | replayed | locked | unavailable. Callers show one generic message to users.
    reason: str
    locked_until: datetime | None = None


# --------------------------------------------------------------------------- encryption
def _cipher():
    raw = getattr(settings, "AUTHORITY_TOTP_ENCRYPTION_KEY", "") or ""
    keys = [item.strip() for item in str(raw).split(",") if item.strip()]
    if not keys:
        raise AuthorityCryptoUnavailable()
    try:
        return MultiFernet([Fernet(key.encode("ascii")) for key in keys])
    except (ValueError, TypeError, UnicodeError):
        raise AuthorityCryptoUnavailable() from None


def encryption_is_configured():
    try:
        _cipher()
    except AuthorityCryptoUnavailable:
        return False
    return True


def _holder_uuid(holder_id):
    return holder_id if isinstance(holder_id, uuid.UUID) else uuid.UUID(str(holder_id))


def encrypt_totp_secret(holder_id, secret):
    """Fernet token binding ``secret`` (bytes) to ``holder_id``."""
    _validate_secret_bytes(secret)
    payload = _PAYLOAD_VERSION + _holder_uuid(holder_id).bytes + secret
    return _cipher().encrypt(payload)


def decrypt_totp_secret(holder_id, token):
    cipher = _cipher()
    try:
        payload = cipher.decrypt(bytes(token))
    except Exception:  # noqa: BLE001 - InvalidToken and malformed input are indistinguishable by design
        raise AuthoritySecretError() from None
    expected = _PAYLOAD_VERSION + _holder_uuid(holder_id).bytes
    if not hmac.compare_digest(payload[: len(expected)], expected):
        raise AuthoritySecretError()
    secret = payload[len(expected):]
    try:
        _validate_secret_bytes(secret)
    except AuthorityTotpError:
        raise AuthoritySecretError() from None
    return secret


def _validate_secret_bytes(secret):
    if not isinstance(secret, bytes) or not (MIN_SECRET_BYTES <= len(secret) <= MAX_SECRET_BYTES):
        raise AuthorityTotpError("Invalid TOTP secret.")


# --------------------------------------------------------------------------- RFC 4226 / 6238
def generate_totp_secret():
    """A new 160-bit random secret as unpadded base32 (what authenticator apps expect)."""
    return base64.b32encode(secrets.token_bytes(SECRET_BYTES)).decode("ascii").rstrip("=")


def decode_totp_secret(secret_b32):
    if not isinstance(secret_b32, str) or not (16 <= len(secret_b32) <= 128):
        raise AuthorityTotpError("Invalid TOTP secret.")
    padded = secret_b32.strip().upper().replace(" ", "")
    padded += "=" * (-len(padded) % 8)
    try:
        secret = base64.b32decode(padded, casefold=True)
    except (ValueError, TypeError):
        raise AuthorityTotpError("Invalid TOTP secret.") from None
    _validate_secret_bytes(secret)
    return secret


def build_otpauth_uri(secret_b32, account_label, issuer):
    """Standard ``otpauth://`` provisioning URI. Contains the secret: show it once, never log it."""
    decode_totp_secret(secret_b32)
    label = f"{quote(issuer, safe='')}:{quote(account_label, safe='')}"
    return (
        f"otpauth://totp/{label}?secret={secret_b32}&issuer={quote(issuer, safe='')}"
        f"&algorithm=SHA1&digits={TOTP_DIGITS}&period={TOTP_STEP_SECONDS}"
    )


def hotp(key, counter, *, digits=TOTP_DIGITS, digestmod=hashlib.sha1):
    if not isinstance(key, bytes) or not key:
        raise AuthorityTotpError("Invalid TOTP secret.")
    if not isinstance(counter, int) or not (0 <= counter < 2**64):
        raise AuthorityTotpError("Invalid TOTP counter.")
    if not (6 <= digits <= 10):
        raise AuthorityTotpError("Invalid TOTP digit count.")
    digest = hmac.new(key, counter.to_bytes(8, "big"), digestmod).digest()
    offset = digest[-1] & 0x0F
    binary = int.from_bytes(digest[offset: offset + 4], "big") & 0x7FFFFFFF
    return str(binary % (10**digits)).zfill(digits)


def totp_counter(now, *, step=TOTP_STEP_SECONDS):
    if not isinstance(now, datetime) or now.tzinfo is None:
        raise AuthorityTotpError("A timezone-aware time is required.")
    return int(now.timestamp()) // step


def totp_code(secret, now, *, offset_steps=0, digits=TOTP_DIGITS, digestmod=hashlib.sha1):
    """The code for ``now`` (plus an optional step offset). Used by enrollment flows and tests."""
    return hotp(secret, totp_counter(now) + offset_steps, digits=digits, digestmod=digestmod)


def _well_formed(code):
    return isinstance(code, str) and len(code) == TOTP_DIGITS and code.isascii() and code.isdigit()


def match_totp(code, secret, now, *, window=TOTP_DRIFT_STEPS):
    """Time-step counter that ``code`` matches within +/- ``window`` steps, else ``None``.

    Every candidate is compared in constant time with no early exit; the newest match wins.
    """
    if not isinstance(window, int) or not (0 <= window <= MAX_DRIFT_STEPS):
        raise AuthorityTotpError("Invalid TOTP drift window.")
    current = totp_counter(now)
    supplied = code.strip() if isinstance(code, str) else code
    well_formed = _well_formed(supplied)
    candidate_input = supplied.encode("ascii") if well_formed else b"0" * TOTP_DIGITS
    matched = None
    for counter in range(max(0, current - window), current + window + 1):
        expected = hotp(secret, counter).encode("ascii")
        if hmac.compare_digest(expected, candidate_input) and well_formed:
            matched = counter
    return matched


# --------------------------------------------------------------------------- holder state
def store_totp_secret(holder_id, secret_b32):
    """Encrypt and store an enrollment secret on a PENDING assignment.

    A new secret makes the previous counter meaningless, so it is cleared, but the failed-attempt and
    lockout state is deliberately KEPT: restarting enrollment must not reset a brute-force window.
    """
    secret = decode_totp_secret(secret_b32)
    token = encrypt_totp_secret(holder_id, secret)
    with transaction.atomic():
        holder = (
            ProtectedAuthorityHolder.objects.select_for_update()
            .filter(pk=holder_id)
            .first()
        )
        if holder is None or holder.status != "pending_enrollment":
            raise AuthorityTotpError("A secret can only be stored for a pending assignment.")
        ProtectedAuthorityHolder.objects.filter(pk=holder.pk).update(
            totp_secret_enc=token,
            totp_last_counter=None,
        )


def verify_holder_totp(holder_id, code, *, now=None, statuses=("active",)):
    """Verify ``code`` for a holder, consuming it on success. See the module docstring for the
    transaction rule: this refuses to run inside an open atomic block."""
    if connection.in_atomic_block:
        raise AuthorityTotpTransactionError()
    now = now or timezone.now()
    if not isinstance(now, datetime) or now.tzinfo is None:
        raise AuthorityTotpError("A timezone-aware time is required.")

    with transaction.atomic():
        holder = (
            ProtectedAuthorityHolder.objects.select_for_update()
            .filter(pk=holder_id)
            .first()
        )
        if holder is None or holder.status not in statuses or not holder.totp_secret_enc:
            return _finish(holder_id, TotpResult(False, "unavailable"))
        if holder.locked_until is not None and holder.locked_until > now:
            return _finish(holder_id, TotpResult(False, "locked", holder.locked_until))

        secret = decrypt_totp_secret(holder.pk, holder.totp_secret_enc)  # raises; no state change
        matched = match_totp(code, secret, now)
        if matched is None:
            return _record_failure(holder, now, "invalid")
        if holder.totp_last_counter is not None and matched <= holder.totp_last_counter:
            return _record_failure(holder, now, "replayed")

        ProtectedAuthorityHolder.objects.filter(pk=holder.pk).update(
            totp_last_counter=matched,
            failed_attempts=0,
            locked_until=None,
        )
        return _finish(holder_id, TotpResult(True, "ok"))


def _effective_attempts(holder, now):
    """Failed attempts in the CURRENT window: an expired lockout starts a fresh window."""
    if holder.locked_until is not None and holder.locked_until <= now:
        return 0
    return holder.failed_attempts


def register_failed_attempt(holder_id, *, now=None, statuses=("active", "pending_enrollment")):
    """Count one failed attempt that is not itself a TOTP check (for example a wrong password during
    enrollment) against the holder's lockout window. Same transaction rule as ``verify_holder_totp``."""
    if connection.in_atomic_block:
        raise AuthorityTotpTransactionError()
    now = now or timezone.now()
    with transaction.atomic():
        holder = (
            ProtectedAuthorityHolder.objects.select_for_update()
            .filter(pk=holder_id)
            .first()
        )
        if holder is None or holder.status not in statuses:
            return _finish(holder_id, TotpResult(False, "unavailable"))
        if holder.locked_until is not None and holder.locked_until > now:
            return _finish(holder_id, TotpResult(False, "locked", holder.locked_until))
        return _record_failure(holder, now, "invalid")


def holder_is_locked(holder_id, *, now=None):
    now = now or timezone.now()
    locked_until = (
        ProtectedAuthorityHolder.objects.filter(pk=holder_id)
        .values_list("locked_until", flat=True)
        .first()
    )
    return locked_until is not None and locked_until > now


def _record_failure(holder, now, reason):
    attempts = min(_effective_attempts(holder, now) + 1, FAILED_ATTEMPTS_CAP)
    locked_until = None
    if attempts >= MAX_FAILED_ATTEMPTS:
        locked_until = now + timedelta(seconds=LOCKOUT_SECONDS)
    ProtectedAuthorityHolder.objects.filter(pk=holder.pk).update(
        failed_attempts=attempts,
        locked_until=locked_until,
    )
    return _finish(holder.pk, TotpResult(False, reason, locked_until))


def _finish(holder_id, result):
    logger.info("event=authority_totp result=%s holder=%s", result.reason, holder_id)
    return result
