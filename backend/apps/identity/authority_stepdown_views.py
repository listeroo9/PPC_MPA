"""Voluntary step-down endpoint (Phase 3E-4C-B).

``POST /api/v1/auth/authority/step-down/`` (Admin JWT; no request field names a user, so a holder can only
ever step down THEMSELF). Body: ``authority_password``, ``authority_code`` and ``confirm: true``.
Refusals: 403 for authority verification, 400 with a code (for example ``no_successor``) once the holder is
verified. Only an active holder is told why a step-down cannot proceed, and only then is a one-time code
spent. Responses are ``no-store``.
"""

from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.throttles import CacheFailureSafeScopedRateThrottle

from .account_serializers import AuthorityStepDownSerializer
from .authority_authorization import (
    OPERATION_STEP_DOWN,
    STEP_DOWN_SCOPE,
    ProtectedOperationDenied,
    authorize_protected_operation,
    record_denial,
)
from .authority_nomination import is_active_holder
from .authority_stepdown import StepDownError, precheck_step_down, record_refusal, step_down
from .permissions import IsAdmin


def _sensitive(response):
    response["Cache-Control"] = "no-store, no-cache, must-revalidate, private, max-age=0"
    response["Pragma"] = "no-cache"
    response["Expires"] = "0"
    return response


class StepDownView(APIView):
    permission_classes = [IsAdmin]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "authority_nomination"

    def post(self, request):
        serializer = AuthorityStepDownSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        actor = request.user
        try:
            if is_active_holder(actor.user_id):
                precheck_step_down(actor_id=actor.user_id)
            authorization = authorize_protected_operation(
                actor=actor,
                operation=OPERATION_STEP_DOWN,
                target_id=actor.user_id,
                scope=STEP_DOWN_SCOPE,
                current_password=values.get("authority_password"),
                code=values.get("authority_code"),
            )
            step_down(actor=actor, authorization=authorization)
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(
                    actor_id=actor.user_id, operation=OPERATION_STEP_DOWN, scope=STEP_DOWN_SCOPE,
                    target_id=actor.user_id, reason=error.reason,
                )
            return _sensitive(Response({"detail": str(error), "code": error.code}, status=403))
        except StepDownError as error:
            record_refusal(actor_id=actor.user_id, reason=error.reason)
            return _sensitive(Response({"detail": str(error), "code": error.reason}, status=error.status))
        return _sensitive(Response({"steppedDown": True}))
