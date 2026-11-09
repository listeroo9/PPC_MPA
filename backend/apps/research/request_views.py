"""HTTP layer for research access requests (Phase R4B).

Views only parse input, call the Phase R4A services, map service exceptions, and
trigger emails. No business rule is re-implemented here.

Public (anonymous, per-IP throttled; no authentication class so a stray
Authorization header can never turn a public call into a 401):
  POST /api/v1/public/research-access/requests/        submit a request
  POST /api/v1/public/research-access/claims/redeem/   redeem a one-time claim (secret in the BODY)

Admin only (IsAdmin; Staff 403; research tokens 401):
  GET  /api/v1/admin/research-access-requests/ and /{id}/
  POST /api/v1/admin/research-access-requests/{id}/approve|reject|reissue-claim/
"""

from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import (
    NotFound,
    ParseError,
    PermissionDenied,
    UnsupportedMediaType,
    ValidationError,
)
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.pagination import OperationalPageNumberPagination
from apps.core.throttles import CacheFailureSafeScopedRateThrottle
from apps.domain.models import ResearchAccessRequest
from apps.identity.permissions import IsAdmin

from .access_requests import (
    GENERIC_CLAIM_FAILURE,
    ClaimInvalid,
    approve_access_request,
    claim_access_request,
    create_access_request,
    create_claim,
    reject_access_request,
)
from .admin_views import ResearchClientStateConflict, _no_store
from .emails import notify_admins_new_request, send_claim_email, send_rejection_email
from .request_serializers import (
    ApproveRequestSerializer,
    PublicSubmitRequestSerializer,
    RejectRequestSerializer,
    build_request_payloads,
)
from .services import (
    ResearchClientPermissionError,
    ResearchClientStateError,
    ResearchClientValidationError,
)

REQUEST_STATUSES = {"pending", "approved", "rejected"}


def _map_service_error(error):
    if isinstance(error, ResearchClientPermissionError):
        raise PermissionDenied(str(error)) from error
    if isinstance(error, ResearchClientValidationError):
        raise ValidationError({"detail": str(error)}) from error
    if isinstance(error, ResearchClientStateError):
        raise ResearchClientStateConflict(
            {"code": "research_client_state_conflict", "detail": str(error)}
        ) from error
    raise error


def _requests_queryset():
    return ResearchAccessRequest.objects.select_related("reviewed_by")


def _payload(request_id):
    request = get_object_or_404(_requests_queryset(), pk=request_id)
    return build_request_payloads([request])[0]


# ------------------------------------------------------------------- public
class _PublicResearchView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    http_method_names = ["post", "options"]

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        # Bodies may carry a one-time credential; never store them.
        response["Cache-Control"] = "no-store"
        response["Pragma"] = "no-cache"
        return response


class ResearchAccessRequestSubmitView(_PublicResearchView):
    throttle_scope = "research_request_submit"

    def post(self, request):
        serializer = PublicSubmitRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        try:
            access_request = create_access_request(
                requester_name=values.get("requester_name"),
                requester_email=values.get("requester_email"),
                organization=values.get("organization"),
                purpose=values.get("purpose"),
                requested_scopes=values.get("requested_scopes"),
            )
        except (ResearchClientValidationError, ResearchClientStateError, ResearchClientPermissionError) as error:
            _map_service_error(error)
        # Best effort: a mail/notification problem never fails the submission.
        notify_admins_new_request(access_request)
        # No ids, no echo, and no email to the requester (the endpoint must not be a mail relay).
        return Response({"status": "received"}, status=status.HTTP_201_CREATED)


class ResearchClaimRedeemView(_PublicResearchView):
    throttle_scope = "research_claim_redeem"

    @staticmethod
    def _invalid():
        # One identical body for EVERY failure (unknown, malformed, used, expired,
        # invalidated, request not approved, bad body shape): no oracle.
        return Response(
            {"detail": GENERIC_CLAIM_FAILURE, "code": "claim_invalid"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    def post(self, request):
        try:
            data = request.data
        except (ParseError, UnsupportedMediaType):
            return self._invalid()
        if not isinstance(data, dict) or set(data) != {"claim"} or not isinstance(data["claim"], str):
            return self._invalid()
        try:
            issued = claim_access_request(data["claim"])
        except ClaimInvalid:
            return self._invalid()
        client = issued.client
        return Response(
            {
                # Shown once by the claim page; the API token is never stored, logged or emailed.
                "credential": issued.token,
                "client": {
                    "name": client.name,
                    "organization": client.organization,
                    "scopes": list(client.scopes),
                    "token_prefix": client.token_prefix,
                    "expires_at": client.expires_at.isoformat() if client.expires_at else None,
                },
            }
        )


# -------------------------------------------------------------------- admin
class ResearchAccessRequestListView(GenericAPIView):
    permission_classes = [IsAdmin]
    pagination_class = OperationalPageNumberPagination

    def get(self, request):
        queryset = _requests_queryset()
        status_filter = request.query_params.get("status")
        if status_filter:
            if status_filter not in REQUEST_STATUSES:
                raise ValidationError({"status": "Use pending, approved or rejected."})
            queryset = queryset.filter(status=status_filter)
        search = (request.query_params.get("search") or "").strip()
        if search:
            if len(search) > 200:
                raise ValidationError({"search": "Search text is too long."})
            from django.db.models import Q

            queryset = queryset.filter(
                Q(requester_name__icontains=search)
                | Q(requester_email__icontains=search)
                | Q(organization__icontains=search)
            )
        page = self.paginate_queryset(queryset.order_by("-submitted_at", "-request_id"))
        return _no_store(self.get_paginated_response(build_request_payloads(page)))


class ResearchAccessRequestDetailView(APIView):
    permission_classes = [IsAdmin]

    def get(self, request, request_id):
        return _no_store(Response(_payload(request_id)))


class ResearchAccessRequestApproveView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, request_id):
        serializer = ApproveRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        kwargs = {"granted_scopes": values.get("granted_scopes"), "admin_note": values.get("admin_note")}
        # Omitted lifetimes fall back to the service defaults (1-day claim, 3-day token).
        for name in ("claim_lifetime_days", "token_lifetime_days"):
            if name in values:
                kwargs[name] = values[name]
        try:
            issued = approve_access_request(actor=request.user, request_id=request_id, **kwargs)
        except (ResearchClientValidationError, ResearchClientStateError, ResearchClientPermissionError) as error:
            _map_service_error(error)
        if issued is None:
            raise NotFound("Not found.")
        # The claim secret goes only into the researcher's email and is then discarded:
        # it is never returned to the Admin.
        email_sent = send_claim_email(issued.request, issued.claim, issued.secret)
        return _no_store(Response({"request": _payload(request_id), "email_sent": email_sent}))


class ResearchAccessRequestRejectView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, request_id):
        serializer = RejectRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            rejected = reject_access_request(
                actor=request.user,
                request_id=request_id,
                admin_note=serializer.validated_data.get("admin_note"),
            )
        except (ResearchClientValidationError, ResearchClientStateError, ResearchClientPermissionError) as error:
            _map_service_error(error)
        if rejected is None:
            raise NotFound("Not found.")
        # Generic email: the Admin's internal note is never sent.
        email_sent = send_rejection_email(rejected)
        return _no_store(Response({"request": _payload(request_id), "email_sent": email_sent}))


class ResearchAccessRequestReissueClaimView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, request_id):
        try:
            issued = create_claim(actor=request.user, request_id=request_id)
        except (ResearchClientValidationError, ResearchClientStateError, ResearchClientPermissionError) as error:
            _map_service_error(error)
        if issued is None:
            raise NotFound("Not found.")
        email_sent = send_claim_email(issued.request, issued.claim, issued.secret)
        return _no_store(Response({"request": _payload(request_id), "email_sent": email_sent}))
