"""Involuntary revocation endpoints (Phase 3E-4D-A). Admin JWT; every action needs the holder's password + fresh
authenticator code. Routes under ``/api/v1/auth/authority/revocations/``:

    GET   ``/``                 open proposals (every active holder, the target included, sees them; nobody else)
    POST  ``/``                 a holder proposes revoking ANOTHER active holder
    POST  ``/{id}/approve/``    a second, independent holder approves; the approval EXECUTES the revocation
    POST  ``/{id}/cancel/``     the proposer withdraws it

There is no endpoint, field or code path that revokes a holder without an approved request. Only a holder is told why
a request cannot proceed, and only then is a one-time code spent. Responses are ``no-store``.
"""

from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.throttles import CacheFailureSafeScopedRateThrottle
from apps.domain.models import AuthorityRequest

from .account_serializers import (
    AuthorityNominationHolderActionSerializer,
    AuthorityRevocationCreateSerializer,
)
from .authority_authorization import (
    OPERATION_REVOKE_APPROVE,
    OPERATION_REVOKE_CANCEL,
    OPERATION_REVOKE_PROPOSE,
    ProtectedOperationDenied,
    authorize_protected_operation,
    record_denial,
)
from .authority_nomination import is_active_holder
from .authority_revocation import (
    RevocationError,
    approve_revocation,
    approve_scope,
    cancel_revocation,
    cancel_scope,
    precheck_approve,
    precheck_cancel,
    precheck_proposal,
    propose_revocation,
    propose_scope,
    record_refusal,
    visible_revocations,
)
from .permissions import IsAdmin


def _sensitive(response):
    response["Cache-Control"] = "no-store, no-cache, must-revalidate, private, max-age=0"
    response["Pragma"] = "no-cache"
    response["Expires"] = "0"
    return response


def _person(user):
    return None if user is None else {"id": str(user.pk), "displayName": user.display_name}


def summary(request):
    return {
        "id": str(request.pk),
        "state": request.state,
        "target": _person(request.subject_user),
        "proposedBy": _person(request.proposed_by),
        "approvedBy": _person(request.cosigned_by),
        "createdAt": request.created_at.isoformat(),
        "expiresAt": request.expires_at.isoformat(),
    }


def _fetch(request_id):
    return AuthorityRequest.objects.select_related("subject_user", "proposed_by", "cosigned_by").get(pk=request_id)


class _RevocationView(APIView):
    permission_classes = [IsAdmin]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "authority_nomination"

    def _error(self, error, *, actor_id, request_id=None, target_id=None):
        record_refusal(actor_id=actor_id, reason=error.reason, request_id=request_id, target_id=target_id)
        return _sensitive(Response({"detail": str(error), "code": error.reason}, status=error.status))

    @staticmethod
    def _denied(error):
        return _sensitive(Response({"detail": str(error), "code": error.code}, status=403))


class RevocationListCreateView(_RevocationView):
    def get(self, request):
        return _sensitive(Response({"results": [summary(item) for item in visible_revocations(request.user.user_id)]}))

    def post(self, request):
        serializer = AuthorityRevocationCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        target_id = values["target_user_id"]
        actor = request.user
        try:
            if is_active_holder(actor.user_id):
                precheck_proposal(actor_id=actor.user_id, target_id=target_id)
            authorization = authorize_protected_operation(
                actor=actor, operation=OPERATION_REVOKE_PROPOSE, target_id=target_id, scope=propose_scope(),
                current_password=values.get("authority_password"), code=values.get("authority_code"),
            )
            created = propose_revocation(actor=actor, target_id=target_id, authorization=authorization, note=values.get("note"))
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(actor_id=actor.user_id, operation=OPERATION_REVOKE_PROPOSE, scope=propose_scope(),
                              target_id=target_id, reason=error.reason)
            return self._denied(error)
        except RevocationError as error:
            return self._error(error, actor_id=actor.user_id, target_id=target_id)
        response = _sensitive(Response(summary(_fetch(created.pk)), status=201))
        return response


class _ActionView(_RevocationView):
    operation = None

    def scope(self, request_id):  # pragma: no cover - overridden
        raise NotImplementedError

    def check(self, actor_id, request_id):  # pragma: no cover - overridden
        raise NotImplementedError

    def act(self, actor, request_id, authorization):  # pragma: no cover - overridden
        raise NotImplementedError

    def post(self, request, request_id):
        serializer = AuthorityNominationHolderActionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        actor = request.user
        scope = self.scope(request_id)
        existing = AuthorityRequest.objects.filter(pk=request_id, kind="revoke").first()
        target_id = existing.subject_user_id if existing else None
        try:
            if is_active_holder(actor.user_id):
                self.check(actor.user_id, request_id)
            authorization = authorize_protected_operation(
                actor=actor, operation=self.operation, target_id=target_id, scope=scope,
                current_password=values.get("authority_password"), code=values.get("authority_code"),
            )
            result = self.act(actor, request_id, authorization)
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(actor_id=actor.user_id, operation=self.operation, scope=scope,
                              target_id=target_id, reason=error.reason)
            return self._denied(error)
        except RevocationError as error:
            return self._error(error, actor_id=actor.user_id, request_id=request_id, target_id=target_id)
        return _sensitive(Response(summary(_fetch(result.pk))))


class RevocationApproveView(_ActionView):
    operation = OPERATION_REVOKE_APPROVE

    def scope(self, request_id):
        return approve_scope(request_id)

    def check(self, actor_id, request_id):
        return precheck_approve(actor_id=actor_id, request_id=request_id)

    def act(self, actor, request_id, authorization):
        return approve_revocation(actor=actor, request_id=request_id, authorization=authorization)


class RevocationCancelView(_ActionView):
    operation = OPERATION_REVOKE_CANCEL

    def scope(self, request_id):
        return cancel_scope(request_id)

    def check(self, actor_id, request_id):
        return precheck_cancel(actor_id=actor_id, request_id=request_id)

    def act(self, actor, request_id, authorization):
        return cancel_revocation(actor=actor, request_id=request_id, authorization=authorization)
