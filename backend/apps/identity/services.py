import secrets
from datetime import datetime, timedelta, timezone as datetime_timezone
from uuid import UUID

from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.core.mail import send_mail
from django.db import transaction
from django.utils import timezone
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from apps.domain.models import User

from .models import LoginMfaChallenge, RefreshTokenSession
from .passwords import verify_password

_DUMMY_PASSWORD_HASH = make_password("not-a-real-user-password")
_OPERATIONAL_ROLE_CODES = {"admin", "staff"}


def invalidate_login_mfa_challenges(user_id, *, purpose="login_mfa", at=None):
    return LoginMfaChallenge.objects.filter(
        user_id=user_id,
        purpose=purpose,
        consumed_at__isnull=True,
        invalidated_at__isnull=True,
    ).update(invalidated_at=at or timezone.now())


def prune_expired_login_mfa_challenges(*, purpose="login_mfa"):
    return LoginMfaChallenge.objects.filter(
        purpose=purpose,
        expires_at__lt=timezone.now(),
    ).delete()[0]


class InvalidCredentials(Exception):
    pass


class InvalidRefreshToken(Exception):
    pass


class InvalidMfaChallenge(Exception):
    pass


def _set_password_hash(user_id, raw_password):
    User.objects.filter(pk=user_id).update(password_hash=make_password(raw_password))


def _create_token_pair(user):
    refresh = RefreshToken()
    refresh["user_id"] = str(user.pk)
    refresh["token_type"] = "refresh"

    access = refresh.access_token
    access["user_id"] = str(user.pk)
    access["token_type"] = "access"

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


def _send_mfa_otp_email(user_email, otp_code):
    send_mail(
        subject="Your login verification code",
        message=f"Your login verification code is: {otp_code}\nThis code expires soon.",
        from_email=getattr(settings, "DEFAULT_FROM_EMAIL", "noreply@localhost"),
        recipient_list=[user_email],
        fail_silently=False,
    )


def create_login_mfa_challenge(email, raw_password, purpose="login_mfa"):
    normalized_email = email.strip()
    prune_expired_login_mfa_challenges(purpose=purpose)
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

        invalidate_login_mfa_challenges(user.pk, purpose=purpose)

        otp_code = _generate_otp_code()
        challenge = LoginMfaChallenge.objects.create(
            user_id=user.pk,
            purpose=purpose,
            otp_hash=_hash_otp(otp_code),
            expires_at=timezone.now() + timedelta(
                seconds=getattr(settings, "MFA_OTP_TTL_SECONDS", 300)
            ),
            max_attempts=getattr(settings, "MFA_MAX_ATTEMPTS", 5),
        )
        _send_mfa_otp_email(user.email, otp_code)
        return challenge


def verify_login_mfa_challenge(challenge_id, otp_value):
    "@transaction.atomic"
    error = None
    user = None

    with transaction.atomic():
        try:
            challenge = LoginMfaChallenge.objects.select_for_update().get(
                challenge_id=challenge_id
            )
        except LoginMfaChallenge.DoesNotExist as exc:
            error = InvalidMfaChallenge()
            challenge = None
        else:
            if challenge.invalidated_at or challenge.consumed_at:
                error = InvalidMfaChallenge()
            elif challenge.expires_at <= timezone.now():
                challenge.invalidated_at = timezone.now()
                challenge.save(update_fields=["invalidated_at"])
                error = InvalidMfaChallenge()
            elif challenge.attempt_count >= challenge.max_attempts:
                challenge.invalidated_at = timezone.now()
                challenge.save(update_fields=["invalidated_at"])
                error = InvalidMfaChallenge()
            elif not check_password(otp_value.strip(), challenge.otp_hash):
                challenge.attempt_count += 1
                if challenge.attempt_count >= challenge.max_attempts:
                    challenge.invalidated_at = timezone.now()
                    challenge.save(
                        update_fields=["attempt_count", "invalidated_at"]
                    )
                else:
                    challenge.save(update_fields=["attempt_count"])
                error = InvalidMfaChallenge()
            else:
                try:
                    user = User.objects.select_for_update().select_related("role").get(
                        pk=challenge.user_id
                    )
                except User.DoesNotExist:
                    challenge.invalidated_at = timezone.now()
                    challenge.save(update_fields=["invalidated_at"])
                    error = InvalidMfaChallenge()
                else:
                    if (
                        user.status != "active"
                        or user.role_code not in _OPERATIONAL_ROLE_CODES
                    ):
                        challenge.invalidated_at = timezone.now()
                        challenge.save(update_fields=["invalidated_at"])
                        error = InvalidMfaChallenge()
                    else:
                        challenge.consumed_at = timezone.now()
                        challenge.save(update_fields=["consumed_at"])

    if error is not None:
        raise error
    return user


def _decode_refresh_token(raw_token):
    try:
        token = RefreshToken(raw_token)
        user_id = UUID(str(token["user_id"]))
        jti = token["jti"]
    except (TokenError, KeyError, TypeError, ValueError) as exc:
        raise InvalidRefreshToken from exc
    return token, user_id, jti


def rotate_refresh_token(raw_token):
    with transaction.atomic():
        token, user_id, jti = _decode_refresh_token(raw_token)
        try:
            user = User.objects.select_for_update().select_related("role").get(pk=user_id)
            session = RefreshTokenSession.objects.select_for_update().get(jti=jti)
        except (RefreshTokenSession.DoesNotExist, User.DoesNotExist) as exc:
            raise InvalidRefreshToken from exc

        if (
            session.revoked_at is not None
            or session.expires_at <= timezone.now()
            or session.user_id != user.pk
            or user.status != "active"
            or user.role_code not in _OPERATIONAL_ROLE_CODES
        ):
            raise InvalidRefreshToken

        session.revoked_at = timezone.now()
        session.save(update_fields=["revoked_at"])
        return _create_token_pair(user)


def revoke_refresh_token(raw_token, authenticated_user):
    with transaction.atomic():
        _token, user_id, jti = _decode_refresh_token(raw_token)
        if str(authenticated_user.pk) != str(user_id):
            raise InvalidRefreshToken
        try:
            session = RefreshTokenSession.objects.select_for_update().get(jti=jti)
        except RefreshTokenSession.DoesNotExist as exc:
            raise InvalidRefreshToken from exc
        if session.user_id != authenticated_user.pk or session.revoked_at is not None:
            raise InvalidRefreshToken
        session.revoked_at = timezone.now()
        session.save(update_fields=["revoked_at"])
        return True
