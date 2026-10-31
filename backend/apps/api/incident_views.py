from collections import defaultdict

from django.http import Http404
from rest_framework.exceptions import APIException, PermissionDenied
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


class FieldIncidentListCreateView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get_permissions(self):
        if self.request.method == "POST":
            return [IsStaff()]
        return super().get_permissions()

    def get(self, request):
        incidents = incident_selectors.list_field_incidents(actor=request.user)
        return Response(IncidentReadSerializer(incidents, many=True).data)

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
        incidents = list(incident_selectors.list_public_field_incidents())
        grouped = defaultdict(list)
        for incident in incidents:
            grouped[incident.mpa_id].append(incident)
        summaries = []
        for mpa_id, mpa_incidents in grouped.items():
            active = [
                incident for incident in mpa_incidents
                if incident.status in {"Open", "Investigating"}
            ]
            resolved = [
                incident for incident in mpa_incidents
                if incident.status == "Resolved"
            ]
            mpa = mpa_incidents[0].mpa
            summaries.append(
                {
                    "mpa_id": mpa_id,
                    "mpa_name": mpa.name,
                    "active_count": len(active),
                    "resolved_count": len(resolved),
                    "total_approved_count": len(mpa_incidents),
                    "incidents": PublicIncidentReadSerializer(
                        mpa_incidents, many=True
                    ).data,
                }
            )
        summaries.sort(key=lambda summary: summary["mpa_name"].casefold())
        return Response({"mpas": summaries})


class PublicMpaFieldIncidentListView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, mpa_id):
        incidents = list(
            incident_selectors.list_public_field_incidents(mpa_id=mpa_id)
        )
        if incidents:
            mpa = incidents[0].mpa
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
        active_count = sum(
            incident.status in {"Open", "Investigating"}
            for incident in incidents
        )
        resolved_count = sum(incident.status == "Resolved" for incident in incidents)
        return Response(
            {
                "mpa_id": mpa.mpa_id,
                "mpa_name": mpa.name,
                "active_count": active_count,
                "resolved_count": resolved_count,
                "total_approved_count": len(incidents),
                "incidents": PublicIncidentReadSerializer(
                    incidents, many=True
                ).data,
            }
        )
