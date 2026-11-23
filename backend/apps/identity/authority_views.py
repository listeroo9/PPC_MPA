"""Authenticated Protected Authority enrollment endpoints (Phase 3E-4B).

Routes (all under ``/api/v1/auth/authority/enrollment/``; Admin JWT required):
    GET   ``/``           does the signed-in Admin have an enrollable pending assignment, and until when
    POST  ``/challenge/`` password -> an enrollment-specific code is emailed (separate from login codes)
    POST  ``/begin/``     password + that email code -> authenticator provisioning data, returned ONCE
    POST  ``/confirm/``   password + authenticator code -> the pending assignment becomes active

The account is ALWAYS the signed-in user: no request field names a user. Every response is marked
``no-store`` (on top of the global API cache policy); provisioning data appears only in the ``begin``
response body, never in a URL, redirect, header, log or audit row. Failures are deliberately generic: the
same message covers a wrong password, wrong code, expired/used code, no pending assignment and an expired one.
"""

from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.throttles import CacheFailureSafeScopedRateThrottle

from .account_serializers import (
    AuthorityEnrollmentBeginSerializer,
    AuthorityEnrollmentChallengeSerializer,
    AuthorityEnrollmentConfirmSerializer,
)
from .authority_enrollment import (
    begin_enrollment,
    confirm_enrollment,
    enrollment_deadline,
    pending_enrollment_for,
    start_enrollment_challenge,
)
from .authority_enrollment_challenge import (
    EnrollmentChallengeCooldown,
    consume_enrollment_challenge,
)
from .authority_totp import AuthorityCryptoUnavailable
from .permissions import IsAdmin
from .services import MfaEmailDeliveryFailed

GENERIC_FAILURE = {"detail": "Enrollment could not be completed."}
UNAVAILABLE = {"detail": "Protected Authority enrollment is not available right now."}


def _sensitive(response, status=None):
    if status is not None:
        response.status_code = status
    response["Cache-Control"] = "no-store, no-cache, must-revalidate, private, max-age=0"
    response["Pragma"] = "no-cache"
    response["Expires"] = "0"
    return response


def _session_id(request):
    token = getattr(request, "auth", None)
    try:
        value = token.get("session_jti")
    except AttributeError:
        return None
    return value if isinstance(value, str) and value else None


def _failure(result, retry_after=None):
    if result.reason == "locked":
        response = Response({"detail": "Too many attempts. Try again later."}, status=429)
        if retry_after:
            response["Retry-After"] = str(retry_after)
        return _sensitive(response)
    return _sensitive(Response(GENERIC_FAILURE, status=400))


class _EnrollmentView(APIView):
    permission_classes = [IsAdmin]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "authority_enrollment"


class EnrollmentStatusView(_EnrollmentView):
    def get(self, request):
        holder = pending_enrollment_for(request.user.user_id)
        if holder is None:
            return _sensitive(Response({"pending": False}))
        deadline = enrollment_deadline(holder)
        return _sensitive(
            Response({"pending": True, "deadline": deadline.isoformat() if deadline else None})
        )


class EnrollmentChallengeView(_EnrollmentView):
    throttle_scope = "authority_enrollment_challenge"

    def post(self, request):
        serializer = AuthorityEnrollmentChallengeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        session_id = _session_id(request)
        if session_id is None:
            return _sensitive(Response(GENERIC_FAILURE, status=400))
        try:
            result, issued = start_enrollment_challenge(
                user_id=request.user.user_id,
                current_password=serializer.validated_data["current_password"],
                session_jti=session_id,
            )
        except AuthorityCryptoUnavailable:
            return _sensitive(Response(UNAVAILABLE, status=503))
        except MfaEmailDeliveryFailed:
            return _sensitive(Response(UNAVAILABLE, status=503))
        except EnrollmentChallengeCooldown as error:
            response = Response({"detail": str(error)}, status=429)
            response["Retry-After"] = str(error.retry_after_seconds)
            return _sensitive(response)
        if not result.ok:
            return _failure(result)
        return _sensitive(
            Response(
                {
                    "challengeId": str(issued.challenge_id),
                    "expiresAt": issued.expires_at.isoformat(),
                    "resendAvailableAt": issued.resend_available_at.isoformat(),
                }
            )
        )


class EnrollmentBeginView(_EnrollmentView):
    def post(self, request):
        serializer = AuthorityEnrollmentBeginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        session_id = _session_id(request)
        if session_id is None:
            return _sensitive(Response(GENERIC_FAILURE, status=400))

        def challenge_check(user, _holder):
            return consume_enrollment_challenge(
                user=user,
                session_jti=session_id,
                challenge_id=values["challenge_id"],
                code=values["email_code"],
            )

        try:
            result = begin_enrollment(
                user_id=request.user.user_id,
                current_password=values["current_password"],
                challenge_check=challenge_check,
            )
        except AuthorityCryptoUnavailable:
            return _sensitive(Response(UNAVAILABLE, status=503))
        if not result.ok:
            return _failure(result)
        provisioning = result.provisioning
        return _sensitive(
            Response({"secret": provisioning.secret, "otpauthUri": provisioning.uri})
        )


class EnrollmentConfirmView(_EnrollmentView):
    def post(self, request):
        serializer = AuthorityEnrollmentConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        try:
            result = confirm_enrollment(
                user_id=request.user.user_id,
                current_password=values["current_password"],
                code=values["authenticator_code"],
            )
        except AuthorityCryptoUnavailable:
            return _sensitive(Response(UNAVAILABLE, status=503))
        if not result.ok:
            return _failure(result)
        return _sensitive(Response({"active": True}))
