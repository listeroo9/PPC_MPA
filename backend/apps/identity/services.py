from datetime import datetime, timezone as datetime_timezone
from uuid import UUID

from django.contrib.auth.hashers import check_password, make_password
from django.db import transaction
from django.utils import timezone
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from apps.domain.models import User

from .models import RefreshTokenSession
from .passwords import verify_password

_DUMMY_PASSWORD_HASH = make_password("not-a-real-user-password")
_OPERATIONAL_ROLE_CODES = {"admin", "staff"}


class InvalidCredentials(Exception):
    pass


class InvalidRefreshToken(Exception):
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
