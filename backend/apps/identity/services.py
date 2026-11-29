import logging
import secrets
from datetime import datetime, timedelta, timezone as datetime_timezone
from uuid import UUID, uuid4

from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.core.exceptions import ValidationError
from django.core.mail import send_mail
from django.core.validators import EmailValidator
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from apps.core.email_format import compose_email, format_duration, format_manila_time, subject as email_subject
from apps.domain.models import User

from .models import LoginMfaChallenge, RefreshTokenSession, UserEmailVerification
from .passwords import verify_password

_DUMMY_PASSWORD_HASH = make_password("not-a-real-user-password")
_OPERATIONAL_ROLE_CODES = {"admin", "staff"}
LOGIN_MFA_PURPOSE = "login_mfa"
EMAIL_VERIFICATION_PURPOSE = "email_verification"
_EMAIL_VALIDATOR = EmailValidator()
logger = logging.getLogger("apps")


def normalize_email(email):
    return email.strip().lower()


def get_email_verification_details(user):
    try:
        state = UserEmailVerification.objects.get(user_id=user.pk)
    except UserEmailVerification.DoesNotExist:
        return False, None
    try:
        _EMAIL_VALIDATOR(user.email)
    except ValidationError:
        return False, None
    verified = bool(
        state.email_verified
        and state.email_verified_at is not None
        and state.verified_email
        and normalize_email(state.verified_email) == normalize_email(user.email)
    )
    return verified, state.email_verified_at if verified else None


def is_email_verified(user):
    verified, _verified_at = get_email_verification_details(user)
    return verified


def is_email_mfa_ready(user):
    return bool(
        user.status == "active"
        and user.role_code in _OPERATIONAL_ROLE_CODES
        and is_email_verified(user)
    )


def _is_development_fixture_email(email):
    if not settings.DEBUG:
        return False
    domain = normalize_email(email).rsplit("@", 1)[-1]
    return domain.endswith((".test", ".invalid"))


def email_verification_required(user):
    return not is_email_mfa_ready(user) and not _is_development_fixture_email(user.email)


def mask_email_address(email):
    local, separator, domain = email.partition("@")
    if not separator or not local or not domain:
        return "***"
    return f"{local[0]}***@{domain}"


def invalidate_login_mfa_challenges(user_id, *, purpose="login_mfa", at=None):
    return LoginMfaChallenge.objects.filter(
        user_id=user_id,
        purpose=purpose,
        consumed_at__isnull=True,
        invalidated_at__isnull=True,
    ).update(invalidated_at=at or timezone.now())


def invalidate_identity_challenges(user_id, *, at=None):
    return LoginMfaChallenge.objects.filter(
        user_id=user_id,
        consumed_at__isnull=True,
        invalidated_at__isnull=True,
    ).update(invalidated_at=at or timezone.now())


def prune_expired_login_mfa_challenges(*, purpose=None):
    now = timezone.now()
    absolute_expiry_cutoff = now - timedelta(
        seconds=settings.MFA_CHALLENGE_MAX_LIFETIME_SECONDS
    )
    challenges = LoginMfaChallenge.objects.all()
    if purpose is not None:
        challenges = challenges.filter(purpose=purpose)
    return challenges.filter(
        Q(expires_at__lt=now) | Q(created_at__lt=absolute_expiry_cutoff)
    ).delete()[0]


class InvalidCredentials(Exception):
    pass


class InvalidRefreshToken(Exception):
    pass


class InvalidMfaChallenge(Exception):
    pass


class MfaResendCooldown(Exception):
    def __init__(self, retry_after):
        super().__init__("MFA resend cooldown has not elapsed.")
        self.retry_after = max(1, retry_after)


class MfaEmailDeliveryFailed(Exception):
    pass


def _lock_mfa_challenge_and_user(challenge_id):
    try:
        user_id = LoginMfaChallenge.objects.values_list("user_id", flat=True).get(
            challenge_id=challenge_id
        )
    except LoginMfaChallenge.DoesNotExist:
        raise InvalidMfaChallenge from None

    try:
        user = User.objects.select_for_update().select_related("role").get(pk=user_id)
    except User.DoesNotExist:
        user = None

    try:
        challenge = LoginMfaChallenge.objects.select_for_update().get(
            challenge_id=challenge_id
        )
    except LoginMfaChallenge.DoesNotExist:
        raise InvalidMfaChallenge from None

    if challenge.user_id != user_id:
        raise InvalidMfaChallenge
    return challenge, user


def _set_password_hash(user_id, raw_password):
    User.objects.filter(pk=user_id).update(password_hash=make_password(raw_password))


def _refresh_family(jti):
    """The login a refresh session belongs to. A login's tokens share one family: the first token's jti is the family id and every
    rotation adds ``<family>.<random>``. Sessions issued before this scheme have a plain jti, which simply is their own family."""
    return jti.partition(".")[0]


def _family_sessions(family):
    return RefreshTokenSession.objects.filter(Q(jti=family) | Q(jti__startswith=f"{family}."))


def _create_token_pair(user, family=None):
    refresh = RefreshToken()
    if family is not None:
        refresh["jti"] = f"{family}.{uuid4().hex}"  # a rotation: same login (family), new token
    refresh["user_id"] = str(user.pk)
    refresh["token_type"] = "refresh"

    access = refresh.access_token
    access["user_id"] = str(user.pk)
    access["token_type"] = "access"
    access["session_jti"] = refresh["jti"]

    RefreshTokenSession.objects.create(
        jti=refresh["jti"],
        user_id=user.pk,
        expires_at=datetime.fromtimestamp(
            refresh["exp"], tz=datetime_timezone.utc
        ),
    )
    return {"access": str(access), "refresh": str(refresh)}


def issue_login_tokens(user):
    return _create_token_pair(user)


def record_successful_login(user):
    """Stamp last_login_at once a login has fully completed (password, MFA and token issuance)."""
    User.objects.filter(pk=user.pk).update(last_login_at=timezone.now())


def authenticate_email_password(email, raw_password):
    email = email.strip()
    with transaction.atomic():
        matches = list(
            User.objects.select_for_update()
            .select_related("role")
            .filter(email__iexact=email)[:2]
        )
        if len(matches) != 1:
            check_password(raw_password, _DUMMY_PASSWORD_HASH)
            raise InvalidCredentials

        user = matches[0]
        if user.password_hash:
            password_valid = verify_password(
                raw_password,
                user.password_hash,
                setter=lambda value: _set_password_hash(user.pk, value),
            )
        else:
            check_password(raw_password, _DUMMY_PASSWORD_HASH)
            password_valid = False
        if (
            not password_valid
            or user.status != "active"
            or user.role_code not in _OPERATIONAL_ROLE_CODES
        ):
            raise InvalidCredentials

        User.objects.filter(pk=user.pk).update(last_login_at=timezone.now())
        return user, _create_token_pair(user)


def generate_login_otp():
    return str(secrets.randbelow(900_000) + 100_000)


def _generate_otp_code():
    return generate_login_otp()


def hash_login_otp(raw_otp):
    return make_password(raw_otp)


def _hash_otp(raw_otp):
    return hash_login_otp(raw_otp)


def otp_expiry_notice(expires_at, fallback_seconds, issued_at=None):
    """'This code expires in 5 minutes, at ... Philippine Time.' from the code's REAL expiry (``expires_at``), so a resend that is
    capped by the challenge's maximum lifetime never promises more time than exists. The period is measured from the moment the
    code was issued (``issued_at``; the current time when omitted) and is never rounded up (see ``format_duration``).
    Falls back to the configured period when no expiry is known."""
    if expires_at is None:
        return f"This code expires in {format_duration(fallback_seconds)}."
    remaining = (expires_at - (issued_at or timezone.now())).total_seconds()
    return f"This code expires in {format_duration(remaining)}, at {format_manila_time(expires_at)}."


def build_otp_email(*, heading, intro, code_label, code, expires_at, fallback_seconds, closing=(), issued_at=None):
    """Shared layout for every emailed one-time code: purpose, the code, the real expiry, a do-not-share warning and an ignore line."""
    return compose_email(
        heading=heading,
        paragraphs=[intro],
        code_label=code_label,
        code=code,
        notices=[
            otp_expiry_notice(expires_at, fallback_seconds, issued_at),
            "Do not share this code with anyone.",
        ],
        closing=[*closing, "If you did not request this code, you can ignore this email."],
    )


def _send_mfa_otp_email(user_email, otp_code, expires_at=None, issued_at=None):
    text, html = build_otp_email(
        heading="Your sign-in verification code",
        intro="Use this code to finish signing in to PPC MPA.",
        code_label="Your login verification code is",
        code=otp_code,
        expires_at=expires_at,
        issued_at=issued_at,
        fallback_seconds=settings.MFA_OTP_TTL_SECONDS,
    )
    _send_otp_email(
        subject=email_subject("Your sign-in verification code"),
        message=text,
        html_message=html,
        recipient=user_email,
        event="mfa_email_delivery_failed",
    )


def _send_email_verification_otp(user_email, otp_code, expires_at=None, issued_at=None):
    text, html = build_otp_email(
        heading="Verify your email address",
        intro="This code verifies ownership of this email address for your PPC MPA account.",
        code_label="Your email verification code is",
        code=otp_code,
        expires_at=expires_at,
        issued_at=issued_at,
        fallback_seconds=settings.EMAIL_VERIFICATION_OTP_TTL_SECONDS,
    )
    _send_otp_email(
        subject=email_subject("Verify your email address"),
        message=text,
        html_message=html,
        recipient=user_email,
        event="email_verification_delivery_failed",
    )


def _send_otp_email(*, subject, message, recipient, event, html_message=None):
    try:
        sent_count = send_mail(
            subject=subject,
            message=message,
            from_email=getattr(settings, "DEFAULT_FROM_EMAIL", "noreply@localhost"),
            recipient_list=[recipient],
            fail_silently=False,
            html_message=html_message,
        )
    except Exception as error:
        logger.error(
            "event=%s error_type=%s",
            event,
            type(error).__name__,
        )
        raise MfaEmailDeliveryFailed from error
    if sent_count != 1:
        logger.error("event=%s error_type=EmailNotSent", event)
        raise MfaEmailDeliveryFailed


def _challenge_settings(purpose):
    if purpose == EMAIL_VERIFICATION_PURPOSE:
        return (
            settings.EMAIL_VERIFICATION_OTP_TTL_SECONDS,
            settings.EMAIL_VERIFICATION_MAX_ATTEMPTS,
        )
    if purpose == LOGIN_MFA_PURPOSE:
        return settings.MFA_OTP_TTL_SECONDS, settings.MFA_MAX_ATTEMPTS
    raise ValueError("Unsupported identity challenge purpose.")


def create_login_mfa_challenge(email, raw_password, purpose=None):
    normalized_email = normalize_email(email)
    prune_expired_login_mfa_challenges()
    with transaction.atomic():
        matches = list(
            User.objects.select_for_update()
            .select_related("role")
            .filter(email__iexact=normalized_email)[:2]
        )
        if len(matches) != 1:
            check_password(raw_password, _DUMMY_PASSWORD_HASH)
            raise InvalidCredentials

        user = matches[0]
        if user.password_hash:
            password_valid = verify_password(
                raw_password,
                user.password_hash,
                setter=lambda value: _set_password_hash(user.pk, value),
            )
        else:
            check_password(raw_password, _DUMMY_PASSWORD_HASH)
            password_valid = False
        if (
            not password_valid
            or user.status != "active"
            or user.role_code not in _OPERATIONAL_ROLE_CODES
        ):
            raise InvalidCredentials

        if purpose is None:
            purpose = (
                EMAIL_VERIFICATION_PURPOSE
                if email_verification_required(user)
                else LOGIN_MFA_PURPOSE
            )
        if purpose not in {LOGIN_MFA_PURPOSE, EMAIL_VERIFICATION_PURPOSE}:
            raise ValueError("Unsupported identity challenge purpose.")

        invalidate_login_mfa_challenges(user.pk, purpose=purpose)

        otp_code = _generate_otp_code()
        now = timezone.now()
        ttl_seconds, max_attempts = _challenge_settings(purpose)
        challenge = LoginMfaChallenge.objects.create(
            user_id=user.pk,
            purpose=purpose,
            target_email=(
                normalize_email(user.email)
                if purpose == EMAIL_VERIFICATION_PURPOSE
                else None
            ),
            otp_hash=_hash_otp(otp_code),
            expires_at=min(
                now + timedelta(seconds=ttl_seconds),
                now + timedelta(seconds=settings.MFA_CHALLENGE_MAX_LIFETIME_SECONDS),
            ),
            max_attempts=max_attempts,
        )
        if purpose == EMAIL_VERIFICATION_PURPOSE:
            _send_email_verification_otp(user.email, otp_code, challenge.expires_at, now)
            logger.info("event=email_verification_started")
        else:
            _send_mfa_otp_email(user.email, otp_code, challenge.expires_at, now)
        return challenge


def resend_login_mfa_challenge(challenge_id, *, purpose=LOGIN_MFA_PURPOSE):
    invalid_challenge = False
    with transaction.atomic():
        challenge, user = _lock_mfa_challenge_and_user(challenge_id)
        now = timezone.now()
        max_lifetime_expires_at = challenge.created_at + timedelta(
            seconds=settings.MFA_CHALLENGE_MAX_LIFETIME_SECONDS
        )
        if (
            challenge.invalidated_at is not None
            or challenge.consumed_at is not None
            or challenge.purpose != purpose
            or challenge.expires_at <= now
            or max_lifetime_expires_at <= now
            or challenge.attempt_count >= challenge.max_attempts
            or user is None
            or user.status != "active"
            or user.role_code not in _OPERATIONAL_ROLE_CODES
            or (
                challenge.purpose == EMAIL_VERIFICATION_PURPOSE
                and (
                    not challenge.target_email
                    or challenge.target_email != normalize_email(user.email)
                )
            )
            or (
                challenge.purpose == LOGIN_MFA_PURPOSE
                and email_verification_required(user)
            )
        ):
            if challenge.invalidated_at is None and challenge.consumed_at is None:
                challenge.invalidated_at = now
                challenge.save(update_fields=["invalidated_at"])
            invalid_challenge = True
        else:
            cooldown_seconds = (
                settings.EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS
                if challenge.purpose == EMAIL_VERIFICATION_PURPOSE
                else settings.MFA_RESEND_COOLDOWN_SECONDS
            )
            resend_available_at = challenge.last_sent_at + timedelta(
                seconds=cooldown_seconds
            )
            if now < resend_available_at:
                raise MfaResendCooldown(
                    int((resend_available_at - now).total_seconds() + 0.999)
                )

            otp_code = _generate_otp_code()
            ttl_seconds, _max_attempts = _challenge_settings(challenge.purpose)
            expires_at = min(
                now + timedelta(seconds=ttl_seconds),
                max_lifetime_expires_at,
            )
            if challenge.purpose == EMAIL_VERIFICATION_PURPOSE:
                _send_email_verification_otp(user.email, otp_code, expires_at, now)
            else:
                _send_mfa_otp_email(user.email, otp_code, expires_at, now)

            challenge.otp_hash = _hash_otp(otp_code)
            challenge.expires_at = expires_at
            challenge.last_sent_at = now
            challenge.save(update_fields=["otp_hash", "expires_at", "last_sent_at"])

    if invalid_challenge:
        raise InvalidMfaChallenge
    return challenge


def verify_login_mfa_challenge(challenge_id, otp_value):
    """Consume the login code and issue the session: ``(user, tokens)``.

    Both happen in ONE transaction while the user row stays locked. Every operation that changes an account's security state locks
    the same row before revoking its sessions, so it runs either before (and the code is refused) or after (and this session is
    revoked with the others). A refusal is raised only after the block, so a failed attempt is still counted; if issuing fails,
    everything rolls back and the code is not spent."""
    error = None
    user = None
    tokens = None
    with transaction.atomic():
        user, error = _consume_identity_challenge(
            challenge_id,
            otp_value,
            expected_purpose=LOGIN_MFA_PURPOSE,
        )
        if error is None:
            tokens = _create_token_pair(user)
            record_successful_login(user)

    if error is not None:
        raise error
    return user, tokens


def verify_email_verification_challenge(challenge_id, otp_value):
    error = None
    user = None
    with transaction.atomic():
        user, error = _consume_identity_challenge(
            challenge_id,
            otp_value,
            expected_purpose=EMAIL_VERIFICATION_PURPOSE,
        )

    if error is not None:
        raise error
    logger.info("event=email_verified")
    return True


def _consume_identity_challenge(challenge_id, otp_value, *, expected_purpose):
    try:
        challenge, user = _lock_mfa_challenge_and_user(challenge_id)
    except InvalidMfaChallenge:
        return None, InvalidMfaChallenge()

    now = timezone.now()
    if (
        challenge.invalidated_at
        or challenge.consumed_at
        or challenge.purpose != expected_purpose
    ):
        return None, InvalidMfaChallenge()
    if (
        challenge.expires_at <= now
        or challenge.created_at
        + timedelta(seconds=settings.MFA_CHALLENGE_MAX_LIFETIME_SECONDS)
        <= now
    ):
        challenge.invalidated_at = now
        challenge.save(update_fields=["invalidated_at"])
        return None, InvalidMfaChallenge()
    if challenge.attempt_count >= challenge.max_attempts:
        challenge.invalidated_at = now
        challenge.save(update_fields=["invalidated_at"])
        return None, InvalidMfaChallenge()
    if not check_password(otp_value.strip(), challenge.otp_hash):
        challenge.attempt_count += 1
        update_fields = ["attempt_count"]
        if challenge.attempt_count >= challenge.max_attempts:
            challenge.invalidated_at = now
            update_fields.append("invalidated_at")
        challenge.save(update_fields=update_fields)
        return None, InvalidMfaChallenge()

    if (
        user is None
        or user.status != "active"
        or user.role_code not in _OPERATIONAL_ROLE_CODES
    ):
        challenge.invalidated_at = now
        challenge.save(update_fields=["invalidated_at"])
        return None, InvalidMfaChallenge()

    if expected_purpose == LOGIN_MFA_PURPOSE:
        if email_verification_required(user):
            challenge.invalidated_at = now
            challenge.save(update_fields=["invalidated_at"])
            return None, InvalidMfaChallenge()
    elif (
        not challenge.target_email
        or challenge.target_email != normalize_email(user.email)
    ):
        challenge.invalidated_at = now
        challenge.save(update_fields=["invalidated_at"])
        return None, InvalidMfaChallenge()
    else:
        state, _created = UserEmailVerification.objects.select_for_update().get_or_create(
            user_id=user.pk,
        )
        state.email_verified = True
        state.verified_email = challenge.target_email
        state.email_verified_at = now
        state.save(
            update_fields=[
                "email_verified",
                "verified_email",
                "email_verified_at",
                "updated_at",
            ]
        )

    challenge.consumed_at = now
    challenge.save(update_fields=["consumed_at"])
    return user, None


def _decode_refresh_token(raw_token):
    try:
        token = RefreshToken(raw_token)
        user_id = UUID(str(token["user_id"]))
        jti = token["jti"]
    except (TokenError, KeyError, TypeError, ValueError) as exc:
        raise InvalidRefreshToken from exc
    return token, user_id, jti


def _handle_rotated_token_reuse(session, now):
    """A revoked refresh token was presented. Never issues credentials; this only decides whether the LOGIN must be revoked.

    Only a token that was ROTATED (a newer token exists in its family) is evidence of replay: a token revoked by logout, a password
    change or a deactivation has no successor and is simply refused. A rotated token presented within the grace window is treated as
    legitimate concurrency (a duplicated tab, a retry after a lost response): refused, nothing else. After the window the whole
    family (that login's current refresh token, and through it its access tokens) is revoked. Other logins of the same user are
    never touched. Returns the number of sessions revoked.
    """
    family = _refresh_family(session.jti)
    superseded = _family_sessions(family).exclude(pk=session.pk).filter(created_at__gte=session.created_at).exists()
    if not superseded:
        return 0
    if now - session.revoked_at <= timedelta(seconds=settings.REFRESH_REPLAY_GRACE_SECONDS):
        return 0
    revoked = _family_sessions(family).filter(revoked_at__isnull=True).update(revoked_at=now)
    logger.warning("event=refresh_replay_detected user=%s family=%s sessions_revoked=%s", session.user_id, family, revoked)
    return revoked


def rotate_refresh_token(raw_token):
    pair = None
    rejected = False
    with transaction.atomic():
        token, user_id, jti = _decode_refresh_token(raw_token)  # an expired or malformed token fails here: expiry is never "theft"
        try:
            user = User.objects.select_for_update().select_related("role").get(pk=user_id)
            session = RefreshTokenSession.objects.select_for_update().get(jti=jti)
        except (RefreshTokenSession.DoesNotExist, User.DoesNotExist) as exc:
            raise InvalidRefreshToken from exc

        now = timezone.now()
        if session.user_id != user.pk:
            raise InvalidRefreshToken
        if session.revoked_at is not None:
            # Rejected, but the replay handling must COMMIT (it revokes the family), so the refusal is raised after the block.
            _handle_rotated_token_reuse(session, now)
            rejected = True
        elif (
            session.expires_at <= now
            or user.status != "active"
            or user.role_code not in _OPERATIONAL_ROLE_CODES
        ):
            raise InvalidRefreshToken
        else:
            session.revoked_at = now
            session.save(update_fields=["revoked_at"])
            pair = _create_token_pair(user, family=_refresh_family(jti))
    if rejected:
        raise InvalidRefreshToken
    return pair


def revoke_refresh_token(raw_token, authenticated_user, *, access_session_jti=None):
    """Logout: revoke the whole LOGIN (refresh-token family) the presented token belongs to.

    The family is revoked even if the presented token was already rotated (another tab may have refreshed in between): logout only
    ever removes access, and it is restricted to the authenticated user and, when given, to the login of the access token used.
    The user row is locked first, exactly as ``rotate_refresh_token`` does, so a rotation running at the same time either finishes
    before (and its successor is revoked here) or runs after (and finds its token revoked): a logout can never leave a live
    successor behind."""
    with transaction.atomic():
        _token, user_id, jti = _decode_refresh_token(raw_token)
        if str(authenticated_user.pk) != str(user_id):
            raise InvalidRefreshToken
        try:
            User.objects.select_for_update().get(pk=authenticated_user.pk)  # same lock order as rotate_refresh_token
        except User.DoesNotExist as exc:
            raise InvalidRefreshToken from exc
        try:
            session = RefreshTokenSession.objects.get(jti=jti)
        except RefreshTokenSession.DoesNotExist as exc:
            raise InvalidRefreshToken from exc
        if session.user_id != authenticated_user.pk:
            raise InvalidRefreshToken
        family = _refresh_family(jti)
        if access_session_jti is not None and _refresh_family(str(access_session_jti)) != family:
            raise InvalidRefreshToken
        _family_sessions(family).filter(user_id=authenticated_user.pk, revoked_at__isnull=True).update(revoked_at=timezone.now())
        return True
