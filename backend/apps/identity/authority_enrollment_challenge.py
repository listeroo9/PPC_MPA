"""Enrollment-specific email code (Phase 3E-4B).

Starting Protected Authority enrollment needs a fresh, single-use email code IN ADDITION to the account
password, so a stolen session plus a guessed password cannot hand an attacker an authenticator.

This reuses the existing challenge table, OTP generator/hash and mail sender; it is not a second MFA
framework. It stays strictly separate from login and email-verification codes:
- its ``purpose`` is ``authority_enrollment:<session digest>``, which is never equal to ``login_mfa`` or
  ``email_verification``, so those verify paths can never consume it and it can never complete a login;
- the purpose also embeds a digest of the CURRENT SESSION (the access token's ``session_jti``), so the code
  works only in the session that requested it (the table has no session column; encoding it in the purpose
  avoids a schema change);
- it is bound to the account (``user_id``) and to the email address it was sent to (``target_email``), is
  short lived (the existing MFA lifetime settings), limited to a few attempts, and consumed exactly once;
- requesting a new code invalidates every earlier enrollment code of the account, and a cooldown applies.

Failed attempts are counted in their own transaction, so, like TOTP verification, these functions refuse to
run inside an open atomic block (a later rollback must not undo an attempt count or a consumption).
"""

import hashlib
import logging
from dataclasses import dataclass
from datetime import timedelta

from django.conf import settings
from django.contrib.auth.hashers import check_password
from django.db import connection, transaction
from django.utils import timezone

from apps.core.email_format import subject as email_subject
from apps.domain.models import User

from .authority_totp import AuthorityTotpTransactionError
from .models import LoginMfaChallenge
from .services import (
    MfaEmailDeliveryFailed,
    _generate_otp_code,
    _hash_otp,
    _send_otp_email,
    build_otp_email,
    normalize_email,
    prune_expired_login_mfa_challenges,
)

logger = logging.getLogger("apps")

PURPOSE_PREFIX = "authority_enrollment:"


class EnrollmentChallengeCooldown(Exception):
    def __init__(self, retry_after_seconds):
        super().__init__("Please wait before requesting another code.")
        self.retry_after_seconds = retry_after_seconds


@dataclass(frozen=True)
class IssuedEnrollmentChallenge:
    challenge_id: object
    expires_at: object
    resend_available_at: object


def session_purpose(session_jti):
    """Purpose string bound to one session. An empty or missing session id is refused."""
    if not isinstance(session_jti, str) or not session_jti:
        raise ValueError("A session is required.")
    return PURPOSE_PREFIX + hashlib.sha256(session_jti.encode("utf-8")).hexdigest()[:32]


def _require_top_level():
    if connection.in_atomic_block:
        raise AuthorityTotpTransactionError()


def issue_enrollment_challenge(*, user, session_jti, now=None):
    """Create and email a new enrollment code; earlier enrollment codes of the account stop working."""
    _require_top_level()
    now = now or timezone.now()
    purpose = session_purpose(session_jti)
    prune_expired_login_mfa_challenges()
    with transaction.atomic():
        locked = User.objects.select_for_update().get(pk=user.pk)
        previous = (
            LoginMfaChallenge.objects.filter(user_id=locked.pk, purpose__startswith=PURPOSE_PREFIX)
            .order_by("-last_sent_at")
            .first()
        )
        if previous is not None:
            available = previous.last_sent_at + timedelta(seconds=settings.MFA_RESEND_COOLDOWN_SECONDS)
            if now < available:
                raise EnrollmentChallengeCooldown(int((available - now).total_seconds() + 0.999))
        LoginMfaChallenge.objects.filter(
            user_id=locked.pk,
            purpose__startswith=PURPOSE_PREFIX,
            consumed_at__isnull=True,
            invalidated_at__isnull=True,
        ).update(invalidated_at=now)
        code = _generate_otp_code()
        challenge = LoginMfaChallenge.objects.create(
            user_id=locked.pk,
            purpose=purpose,
            target_email=normalize_email(locked.email),
            otp_hash=_hash_otp(code),
            expires_at=min(
                now + timedelta(seconds=settings.MFA_OTP_TTL_SECONDS),
                now + timedelta(seconds=settings.MFA_CHALLENGE_MAX_LIFETIME_SECONDS),
            ),
            max_attempts=settings.MFA_MAX_ATTEMPTS,
        )
        text, html = build_otp_email(
            heading="Protected Authority enrollment code",
            intro="Use this code only if you started enrolling an authenticator for Protected Authority in PPC MPA. It works once.",
            code_label="Your Protected Authority enrollment code is",
            code=code,
            expires_at=challenge.expires_at,
            issued_at=now,
            fallback_seconds=settings.MFA_OTP_TTL_SECONDS,
            closing=["If you did not ask for it, do not share it and tell an administrator."],
        )
        _send_otp_email(
            subject=email_subject("Protected Authority enrollment code"),
            message=text,
            html_message=html,
            recipient=locked.email,
            event="authority_enrollment_delivery_failed",
        )  # a delivery failure raises MfaEmailDeliveryFailed and rolls the challenge back
    logger.info("event=authority_enrollment_challenge result=issued")
    return IssuedEnrollmentChallenge(
        challenge_id=challenge.challenge_id,
        expires_at=challenge.expires_at,
        resend_available_at=now + timedelta(seconds=settings.MFA_RESEND_COOLDOWN_SECONDS),
    )


def consume_enrollment_challenge(*, user, session_jti, challenge_id, code, now=None):
    """True only for a live, unused code that belongs to this account, this session and this email; the
    code is consumed. Every other outcome is False (generic) and counts against the challenge's attempts."""
    _require_top_level()
    now = now or timezone.now()
    try:
        purpose = session_purpose(session_jti)
    except ValueError:
        return False
    if not isinstance(code, str) or not code.strip() or len(code.strip()) > 16:
        return False
    with transaction.atomic():
        challenge = LoginMfaChallenge.objects.select_for_update().filter(pk=challenge_id).first()
        if (
            challenge is None
            or challenge.user_id != user.pk
            or challenge.purpose != purpose  # another session, or a login/verification code
            or challenge.consumed_at is not None
            or challenge.invalidated_at is not None
        ):
            return False
        if (
            challenge.expires_at <= now
            or challenge.created_at + timedelta(seconds=settings.MFA_CHALLENGE_MAX_LIFETIME_SECONDS) <= now
            or challenge.attempt_count >= challenge.max_attempts
        ):
            LoginMfaChallenge.objects.filter(pk=challenge.pk).update(invalidated_at=now)
            return False
        current_user = User.objects.select_for_update().filter(pk=user.pk).first()
        if (
            current_user is None
            or not challenge.target_email
            or challenge.target_email != normalize_email(current_user.email)
        ):
            LoginMfaChallenge.objects.filter(pk=challenge.pk).update(invalidated_at=now)
            return False
        if not check_password(code.strip(), challenge.otp_hash):
            attempts = challenge.attempt_count + 1
            fields = {"attempt_count": attempts}
            if attempts >= challenge.max_attempts:
                fields["invalidated_at"] = now
            LoginMfaChallenge.objects.filter(pk=challenge.pk).update(**fields)
            return False
        LoginMfaChallenge.objects.filter(pk=challenge.pk).update(consumed_at=now)
    return True


__all__ = [
    "EnrollmentChallengeCooldown",
    "IssuedEnrollmentChallenge",
    "MfaEmailDeliveryFailed",
    "consume_enrollment_challenge",
    "issue_enrollment_challenge",
    "session_purpose",
]
