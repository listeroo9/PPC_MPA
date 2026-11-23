"""Authenticated nomination endpoints for adding a Protected Authority holder (Phase 3E-4C-A).

Routes under ``/api/v1/auth/authority/nominations/`` (Admin JWT required):
    GET   ``/``                    open nominations the caller may see (own, or all for an active holder)
    POST  ``/``                    a holder proposes adding an Admin       (password + authenticator code)
    POST  ``/{id}/cosign/``        another holder cosigns                  (password + authenticator code)
    POST  ``/{id}/cancel/``        a holder cancels an open nomination     (password + authenticator code)
    POST  ``/{id}/accept/``        the nominee accepts                     (current password)
    POST  ``/{id}/decline/``       the nominee declines                    (current password)

Holder actions go through ``authorize_protected_operation`` (outside any transaction) bound to the operation,
the nominee and the request, and are re-checked in the service. Only holders learn why a nomination cannot
proceed, and only then is a one-time code spent. Accepting never activates authority: the nominee still
completes enrollment (password, enrollment email code, authenticator).
"""

from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.throttles import CacheFailureSafeScopedRateThrottle
from apps.domain.models import AuthorityRequest

from .account_serializers import (
    AuthorityNominationCreateSerializer,
    AuthorityNominationHolderActionSerializer,
    AuthorityNominationNomineeActionSerializer,
)
from .authority_authorization import (
    OPERATION_CANCEL_NOMINATION,
    OPERATION_COSIGN,
    OPERATION_NOMINATE,
    ProtectedOperationDenied,
    authorize_protected_operation,
    record_denial,
)
from .authority_enrollment import TRANSFER_ENROLLMENT_VALIDITY
from .authority_nomination import (
    NominationError,
    accept_nomination,
    cancel_nomination,
    cancel_scope,
    cosign_nomination,
    cosign_scope,
    decline_nomination,
    is_active_holder,
    nominate_scope,
    precheck_cancel,
    precheck_cosign,
    precheck_proposal,
    propose_nomination,
    record_refusal,
    visible_nominations,
)
from .permissions import IsAdmin


def _sensitive(response, status=None):
    if status is not None:
        response.status_code = status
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
        "nominee": _person(request.subject_user),
        "proposedBy": _person(request.proposed_by),
        "cosignedBy": _person(request.cosigned_by),
        "cosigned": request.cosigned_by_id is not None,
        "createdAt": request.created_at.isoformat(),
        "expiresAt": request.expires_at.isoformat(),
        "enrollmentWindowDays": TRANSFER_ENROLLMENT_VALIDITY.days,
    }


def _refused(error, *, actor_id, request_id=None, nominee_id=None):
    record_refusal(actor_id=actor_id, reason=error.reason, request_id=request_id, nominee_id=nominee_id)
    return _sensitive(Response({"detail": str(error), "code": error.reason}, status=error.status))


def _denied(error):
    return _sensitive(Response({"detail": str(error), "code": error.code}, status=403))


class _NominationView(APIView):
    permission_classes = [IsAdmin]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "authority_nomination"


class NominationListCreateView(_NominationView):
    def get(self, request):
        return _sensitive(Response({"results": [summary(item) for item in visible_nominations(request.user.user_id)]}))

    def post(self, request):
        serializer = AuthorityNominationCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        nominee_id = values["nominee_user_id"]
        actor = request.user
        scope = nominate_scope()
        try:
            if is_active_holder(actor.user_id):  # only a holder is told why a nomination cannot proceed
                precheck_proposal(actor_id=actor.user_id, nominee_id=nominee_id)
            authorization = authorize_protected_operation(
                actor=actor, operation=OPERATION_NOMINATE, target_id=nominee_id, scope=scope,
                current_password=values.get("authority_password"), code=values.get("authority_code"),
            )
            created = propose_nomination(
                actor=actor, nominee_id=nominee_id, authorization=authorization, note=values.get("note"),
            )
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(actor_id=actor.user_id, operation=OPERATION_NOMINATE, scope=scope,
                              target_id=nominee_id, reason=error.reason)
            return _denied(error)
        except NominationError as error:
            return _refused(error, actor_id=actor.user_id, nominee_id=nominee_id)
        created = AuthorityRequest.objects.select_related("subject_user", "proposed_by", "cosigned_by").get(pk=created.pk)
        return _sensitive(Response(summary(created), status=201))


class _HolderActionView(_NominationView):
    operation = None
    scope_for = None

    def check(self, actor_id, request_id):  # pragma: no cover - overridden
        raise NotImplementedError

    def act(self, actor, request_id, authorization):  # pragma: no cover - overridden
        raise NotImplementedError

    def post(self, request, request_id):
        serializer = AuthorityNominationHolderActionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        actor = request.user
        scope = self.scope_for(request_id)
        nominee_id = None
        try:
            if is_active_holder(actor.user_id):
                nominee_id = self.check(actor.user_id, request_id).subject_user_id
            else:
                existing = AuthorityRequest.objects.filter(pk=request_id).first()
                nominee_id = existing.subject_user_id if existing else None
            authorization = authorize_protected_operation(
                actor=actor, operation=self.operation, target_id=nominee_id, scope=scope,
                current_password=values.get("authority_password"), code=values.get("authority_code"),
            )
            result = self.act(actor, request_id, authorization)
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(actor_id=actor.user_id, operation=self.operation, scope=scope,
                              target_id=nominee_id, reason=error.reason)
            return _denied(error)
        except NominationError as error:
            return _refused(error, actor_id=actor.user_id, request_id=request_id, nominee_id=nominee_id)
        result = AuthorityRequest.objects.select_related("subject_user", "proposed_by", "cosigned_by").get(pk=result.pk)
        return _sensitive(Response(summary(result)))


class NominationCosignView(_HolderActionView):
    operation = OPERATION_COSIGN
    scope_for = staticmethod(cosign_scope)

    def check(self, actor_id, request_id):
        return precheck_cosign(actor_id=actor_id, request_id=request_id)

    def act(self, actor, request_id, authorization):
        return cosign_nomination(actor=actor, request_id=request_id, authorization=authorization)


class NominationCancelView(_HolderActionView):
    operation = OPERATION_CANCEL_NOMINATION
    scope_for = staticmethod(cancel_scope)

    def check(self, actor_id, request_id):
        return precheck_cancel(request_id=request_id)

    def act(self, actor, request_id, authorization):
        return cancel_nomination(actor=actor, request_id=request_id, authorization=authorization)


class _NomineeActionView(_NominationView):
    def act(self, nominee, request_id, current_password):  # pragma: no cover - overridden
        raise NotImplementedError

    def post(self, request, request_id):
        serializer = AuthorityNominationNomineeActionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = self.act(request.user, request_id, serializer.validated_data["current_password"])
        except NominationError as error:
            return _refused(error, actor_id=request.user.user_id, request_id=request_id)
        request_row = AuthorityRequest.objects.select_related("subject_user", "proposed_by", "cosigned_by").get(
            pk=request_id
        )
        payload = summary(request_row)
        if hasattr(result, "granted_how"):  # accept returns the new PENDING assignment
            payload["assignment"] = {"status": result.status}
        return _sensitive(Response(payload))


class NominationAcceptView(_NomineeActionView):
    def act(self, nominee, request_id, current_password):
        return accept_nomination(nominee=nominee, request_id=request_id, current_password=current_password)


class NominationDeclineView(_NomineeActionView):
    def act(self, nominee, request_id, current_password):
        return decline_nomination(nominee=nominee, request_id=request_id, current_password=current_password)
