"""Admin-only Research API credential management (Phase R2).

Mounted under /api/v1/admin/research-api-clients/ — deliberately NOT under the
researcher-facing /api/v1/research/ namespace. Uses the normal dashboard JWT
authentication; research (ppcr_) tokens are declined by that authenticator, so
they can never manage credentials. Any active Admin may manage any credential
(Admins are peers); no approval workflow applies.
"""

from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.pagination import OperationalPageNumberPagination
from apps.domain.models import ResearchApiAccessLog, ResearchApiClient
from apps.identity.permissions import IsAdmin

from .admin_serializers import (
    ResearchAccessLogReadSerializer,
    ResearchClientCreateSerializer,
    ResearchClientReadSerializer,
    ResearchClientRevokeSerializer,
    ResearchClientRotateSerializer,
    revoked_scopes_by_client,
)
from .services import (
    ResearchClientPermissionError,
    ResearchClientStateError,
    ResearchClientValidationError,
    issue_research_client,
    revoke_research_client,
    rotate_research_client,
)


class ResearchClientStateConflict(APIException):
    status_code = 409
    default_code = "research_client_state_conflict"


def _no_store(response):
    # Responses may carry a one-time credential or credential metadata.
    response["Cache-Control"] = "no-store"
    response["Pragma"] = "no-cache"
    return response


def _clients_queryset():
    return ResearchApiClient.objects.select_related("created_by", "revoked_by").defer("token_hash")


def _serialize_client(client, now=None):
    return ResearchClientReadSerializer(client, context={"now": now or timezone.now()}).data


def _serialize_client_with_grant(client, now=None):
    """Detail/issue payload: the client plus its grant (datasets, modes, targets with
    origin, revocation) so an Admin can review and revoke individual datasets."""
    from .grants import grant_summary

    data = dict(_serialize_client(client, now))
    summary = grant_summary(client.grant, include_availability=True)
    summary["request_id"] = str(client.grant.request_id) if client.grant.request_id else None
    data["grant"] = summary
    return data


def _raise_service_error(error):
    if isinstance(error, ResearchClientPermissionError):
        raise PermissionDenied(str(error)) from error
    if isinstance(error, ResearchClientValidationError):
        raise ValidationError({"detail": str(error)}) from error
    if isinstance(error, ResearchClientStateError):
        raise ResearchClientStateConflict({"code": "research_client_state_conflict", "detail": str(error)}) from error
    raise error


class ResearchClientListCreateView(GenericAPIView):
    permission_classes = [IsAdmin]
    pagination_class = OperationalPageNumberPagination

    def get(self, request):
        clients = _clients_queryset().order_by("-created_at", "-research_client_id")
        page = self.paginate_queryset(clients)
        successor_map = {}
        for successor in ResearchApiClient.objects.filter(
            rotated_from_client_id__in=[client.research_client_id for client in page]
        ).values("rotated_from_client_id", "research_client_id"):
            successor_map.setdefault(successor["rotated_from_client_id"], []).append(
                successor["research_client_id"]
            )
        revoked = revoked_scopes_by_client(page)
        for client in page:
            client.prefetched_successor_ids = successor_map.get(client.research_client_id, [])
            client.prefetched_revoked_scopes = revoked[client.research_client_id]
        now = timezone.now()
        data = ResearchClientReadSerializer(page, many=True, context={"now": now}).data
        return _no_store(self.get_paginated_response(data))

    def post(self, request):
        serializer = ResearchClientCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        try:
            issued = issue_research_client(
                actor=request.user,
                name=values["name"],
                organization=values["organization"],
                contact_email=values["contact_email"],
                purpose=values["purpose"],
                scopes=values.get("scopes"),
                items=values.get("items"),
                expires_at=values.get("expires_at"),
            )
        except (ResearchClientPermissionError, ResearchClientValidationError, ResearchClientStateError) as error:
            _raise_service_error(error)
        client = _clients_queryset().get(pk=issued.client.pk)
        return _no_store(Response(
            {"client": _serialize_client_with_grant(client), "credential": issued.token},
            status=status.HTTP_201_CREATED,
        ))


class ResearchClientDetailView(APIView):
    permission_classes = [IsAdmin]

    def get(self, request, client_id):
        client = get_object_or_404(_clients_queryset(), pk=client_id)
        return _no_store(Response(_serialize_client_with_grant(client)))


class ResearchClientRevokeView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, client_id):
        serializer = ResearchClientRevokeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            revoked = revoke_research_client(
                actor=request.user,
                client_id=client_id,
                reason=serializer.validated_data["reason"],
            )
        except (ResearchClientPermissionError, ResearchClientValidationError, ResearchClientStateError) as error:
            _raise_service_error(error)
        if revoked is None:
            return _no_store(Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND))
        client = _clients_queryset().get(pk=revoked.pk)
        return _no_store(Response(_serialize_client(client)))


class ResearchClientRotateView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, client_id):
        serializer = ResearchClientRotateSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        try:
            issued = rotate_research_client(actor=request.user, client_id=client_id)
        except (ResearchClientPermissionError, ResearchClientValidationError, ResearchClientStateError) as error:
            _raise_service_error(error)
        if issued is None:
            return _no_store(Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND))
        now = timezone.now()
        new_client = _clients_queryset().get(pk=issued.client.pk)
        previous = _clients_queryset().get(pk=issued.client.rotated_from_client_id)
        return _no_store(Response(
            {
                "client": _serialize_client(new_client, now),
                "previous_client": _serialize_client(previous, now),
                "credential": issued.token,
            },
            status=status.HTTP_201_CREATED,
        ))


class ResearchClientAccessLogListView(GenericAPIView):
    permission_classes = [IsAdmin]
    pagination_class = OperationalPageNumberPagination

    def get(self, request, client_id):
        get_object_or_404(ResearchApiClient.objects.only("research_client_id"), pk=client_id)
        logs = ResearchApiAccessLog.objects.filter(research_client_id=client_id).order_by(
            "-requested_at", "-access_log_id"
        )
        page = self.paginate_queryset(logs)
        return _no_store(self.get_paginated_response(
            ResearchAccessLogReadSerializer(page, many=True).data
        ))
