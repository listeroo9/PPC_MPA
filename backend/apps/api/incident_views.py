from collections import defaultdict

from django.conf import settings
from django.db.models import Count, F, Q, Window
from django.db.models.functions import RowNumber
from django.http import Http404
from rest_framework import serializers
from rest_framework.exceptions import APIException, PermissionDenied
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.domain.selectors import incidents as incident_selectors
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.incidents import (
    FieldIncidentConflict,
    FieldIncidentPermissionError,
    change_field_incident_status,
    create_field_incident_draft,
    review_field_incident,
    submit_field_incident,
    update_field_incident_draft,
)
from apps.identity.permissions import IsAdmin, IsAdminOrStaff, IsStaff
from apps.domain.models.enums import IncidentOperationalStatus, IncidentReviewStatus
from .pagination import OperationalPageNumberPagination

from .incident_serializers import (
    EmptyIncidentCommandSerializer,
    IncidentCreateSerializer,
    IncidentReadSerializer,
    IncidentReturnSerializer,
    IncidentStatusSerializer,
    IncidentUpdateSerializer,
    PublicIncidentReadSerializer,
)


def _incident_command_error(exc):
    if isinstance(exc, FieldIncidentPermissionError):
        raise PermissionDenied(
            {"code": "field_incident_permission_denied", "detail": str(exc)}
        ) from exc
    if isinstance(exc, FieldIncidentConflict):
        error = APIException(
            {"code": "field_incident_conflict", "detail": str(exc)}
        )
        error.status_code = 409
        raise error from exc
    if isinstance(exc, DomainValidationError):
        issues = [
            {"code": issue.code, "detail": issue.message, "context": issue.details}
            for issue in exc.result.errors
        ]
        error = APIException(
            {
                "code": exc.domain_code,
                "detail": str(exc),
                "issues": issues,
            }
        )
        error.status_code = 400
        raise error from exc
    raise exc


def _incident_read_response(incident, *, status=200):
    instance = incident_selectors.get_field_incident(incident.incident_id).first()
    return Response(IncidentReadSerializer(instance).data, status=status)


class FieldIncidentListCreateView(GenericAPIView):
    permission_classes = [IsAdminOrStaff]
    pagination_class = OperationalPageNumberPagination

    def get_permissions(self):
        if self.request.method == "POST":
            return [IsStaff()]
        return super().get_permissions()

    def get(self, request):
        incidents = incident_selectors.list_field_incidents(actor=request.user)
        filters = IncidentListFilters(data=request.query_params)
        filters.is_valid(raise_exception=True)
        if filters.validated_data.get("status"):
            incidents = incidents.filter(status=filters.validated_data["status"])
        if filters.validated_data.get("review_status"):
            incidents = incidents.filter(
                review_status=filters.validated_data["review_status"]
            )
        if filters.validated_data.get("mpa_id"):
            incidents = incidents.filter(mpa_id=filters.validated_data["mpa_id"])
        if filters.validated_data.get("search"):
            search = filters.validated_data["search"]
            incidents = incidents.filter(
                Q(violation_type__icontains=search)
                | Q(mpa__name__icontains=search)
                | Q(location_description__icontains=search)
                | Q(reported_by__display_name__icontains=search)
                | Q(review_status__icontains=search)
                | Q(status__icontains=search)
            )
        page = self.paginate_queryset(incidents)
        data = IncidentReadSerializer(page, many=True).data
        return self.get_paginated_response(data)

    def post(self, request):
        serializer = IncidentCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            incident = create_field_incident_draft(
                actor=request.user,
                **serializer.validated_data,
            )
        except (DomainValidationError, FieldIncidentConflict, FieldIncidentPermissionError) as exc:
            _incident_command_error(exc)
        return _incident_read_response(incident, status=201)


class FieldIncidentDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get(self, request, incident_id):
        queryset = incident_selectors.get_field_incident(incident_id)
        if request.user.role_code != "admin":
            from django.db.models import Q

            queryset = queryset.filter(
                Q(review_status="approved")
                | Q(reported_by_id=request.user.user_id)
            )
        incident = queryset.first()
        if incident is None:
            raise Http404
        return Response(IncidentReadSerializer(incident).data)

    def patch(self, request, incident_id):
        if request.user.role_code != "staff":
            raise PermissionDenied(
                {"code": "field_incident_permission_denied"}
            )
        serializer = IncidentUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            incident = update_field_incident_draft(
                incident_id=incident_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (DomainValidationError, FieldIncidentConflict, FieldIncidentPermissionError) as exc:
            _incident_command_error(exc)
        if incident is None:
            raise Http404
        return _incident_read_response(incident)


class FieldIncidentSubmitView(APIView):
    permission_classes = [IsStaff]

    def post(self, request, incident_id):
        EmptyIncidentCommandSerializer(data=request.data).is_valid(raise_exception=True)
        try:
            incident = submit_field_incident(
                incident_id=incident_id,
                actor=request.user,
            )
        except (DomainValidationError, FieldIncidentConflict, FieldIncidentPermissionError) as exc:
            _incident_command_error(exc)
        if incident is None:
            raise Http404
        return _incident_read_response(incident)


class FieldIncidentApproveView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, incident_id):
        EmptyIncidentCommandSerializer(data=request.data).is_valid(raise_exception=True)
        try:
            incident = review_field_incident(
                incident_id=incident_id,
                actor=request.user,
                approve=True,
            )
        except (DomainValidationError, FieldIncidentConflict, FieldIncidentPermissionError) as exc:
            _incident_command_error(exc)
        if incident is None:
            raise Http404
        return _incident_read_response(incident)


class FieldIncidentReturnView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, incident_id):
        serializer = IncidentReturnSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            incident = review_field_incident(
                incident_id=incident_id,
                actor=request.user,
                approve=False,
                feedback=serializer.validated_data["feedback"],
            )
        except (DomainValidationError, FieldIncidentConflict, FieldIncidentPermissionError) as exc:
            _incident_command_error(exc)
        if incident is None:
            raise Http404
        return _incident_read_response(incident)


class FieldIncidentStatusView(APIView):
    permission_classes = [IsAdminOrStaff]

    def post(self, request, incident_id):
        serializer = IncidentStatusSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            incident = change_field_incident_status(
                incident_id=incident_id,
                actor=request.user,
                new_status=serializer.validated_data["status"],
            )
        except (DomainValidationError, FieldIncidentConflict, FieldIncidentPermissionError) as exc:
            _incident_command_error(exc)
        if incident is None:
            raise Http404
        return _incident_read_response(incident)


class PublicFieldIncidentListView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        summaries = _public_incident_summaries()
        return Response({"mpas": summaries})


def _public_incident_summaries(*, mpa_id=None):
        queryset = incident_selectors.list_public_field_incidents(mpa_id=mpa_id)
        counts = list(
            queryset.order_by().values("mpa_id", "mpa__name").annotate(
                total_count=Count("incident_id"),
                active_count=Count(
                    "incident_id",
                    filter=Q(status__in=("Open", "Investigating")),
                ),
                resolved_count=Count(
                    "incident_id",
                    filter=Q(status="Resolved"),
                ),
            )
        )
        recent = (
            queryset.annotate(
                public_rank=Window(
                    expression=RowNumber(),
                    partition_by=[F("mpa_id")],
                    order_by=[
                        F("reported_at").desc(),
                        F("occurred_at").desc(),
                        F("incident_id").asc(),
                    ],
                )
            )
            .filter(public_rank__lte=settings.MAX_PUBLIC_INCIDENTS_PER_MPA)
            .order_by("mpa_id", "-reported_at", "-occurred_at", "incident_id")
        )
        grouped = defaultdict(list)
        for incident in recent:
            grouped[incident.mpa_id].append(incident)
        summaries = []
        for mpa_counts in counts:
            current_mpa_id = mpa_counts["mpa_id"]
            mpa_incidents = grouped.get(current_mpa_id, [])
            summaries.append(
                {
                    "mpa_id": current_mpa_id,
                    "mpa_name": mpa_counts["mpa__name"],
                    "active_count": mpa_counts["active_count"],
                    "resolved_count": mpa_counts["resolved_count"],
                    "total_approved_count": mpa_counts["total_count"],
                    "incidents": PublicIncidentReadSerializer(
                        mpa_incidents, many=True
                    ).data,
                }
            )
        summaries.sort(key=lambda summary: summary["mpa_name"].casefold())
        return summaries


class PublicMpaFieldIncidentListView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, mpa_id):
        summaries = _public_incident_summaries(mpa_id=mpa_id)
        if summaries:
            return Response(summaries[0])
        else:
            from apps.domain.models import Mpa

            mpa = Mpa.objects.filter(
                mpa_id=mpa_id,
                deleted_at__isnull=True,
                status="active",
                archived_at__isnull=True,
            ).first()
            if mpa is None:
                raise Http404
        return Response(
            {
                "mpa_id": mpa.mpa_id,
                "mpa_name": mpa.name,
                "active_count": 0,
                "resolved_count": 0,
                "total_approved_count": 0,
                "incidents": [],
            }
        )


class IncidentListFilters(serializers.Serializer):
    status = serializers.ChoiceField(
        required=False, choices=IncidentOperationalStatus.choices
    )
    review_status = serializers.ChoiceField(
        required=False, choices=IncidentReviewStatus.choices
    )
    mpa_id = serializers.UUIDField(required=False)
    search = serializers.CharField(
        required=False,
        max_length=settings.API_MAX_SEARCH_QUERY_LENGTH,
        trim_whitespace=True,
    )
