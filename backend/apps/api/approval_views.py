from django.db.models import Case, IntegerField, Value, When
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.exceptions import APIException, NotFound, PermissionDenied
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.domain.models import ApprovalRequest
from apps.domain.models.enums import ApprovalAction, ApprovalRequestType
from apps.domain.services.approvals import (
    approve_request,
    reject_request,
    submit_approval_request,
)
from apps.domain.services.boundary_versions import (
    BoundaryDraftPermissionError,
    BoundaryVersionConflict,
    submit_boundary_draft,
)
from apps.domain.services.approvals.errors import (
    ApprovalPermissionError,
    ApprovalRequestFinalized,
    ApprovalRequestNotFound,
    ApprovalWorkflowError,
)
from apps.domain.services.errors import DomainValidationError
from apps.identity.permissions import IsAdmin, IsAdminOrStaff

from .approval_serializers import (
    ApprovalDecisionSerializer,
    ApprovalRejectionSerializer,
    ApprovalRequestSerializer,
    ApprovalSubmissionSerializer,
)
from .pagination import OperationalPageNumberPagination


class ApprovalListFilters(serializers.Serializer):
    status = serializers.ChoiceField(
        required=False, choices=(("pending", "Pending"), ("approved", "Approved"), ("rejected", "Rejected"))
    )
    request_type = serializers.ChoiceField(
        required=False, choices=ApprovalRequestType.choices
    )
    action = serializers.ChoiceField(
        required=False, choices=ApprovalAction.choices
    )

    def to_internal_value(self, data):
        if hasattr(data, "keys"):
            unknown = set(data.keys()) - set(self.fields)
            if unknown:
                raise serializers.ValidationError(
                    {"unknown_filters": sorted(unknown)}
                )
        return super().to_internal_value(data)


def _service_error(exc):
    if isinstance(exc, ApprovalPermissionError):
        raise PermissionDenied(
            {"code": exc.domain_code, "detail": str(exc)}
        ) from exc
    if isinstance(exc, ApprovalRequestNotFound):
        raise NotFound({"code": exc.domain_code, "detail": str(exc)}) from exc
    if isinstance(exc, ApprovalRequestFinalized):
        error = APIException({"code": exc.domain_code, "detail": str(exc)})
        error.status_code = 409
        raise error from exc
    if isinstance(exc, ApprovalWorkflowError):
        details = [
            {"code": issue.code, "detail": issue.message, "context": issue.details}
            for issue in exc.result.errors
        ]
        if exc.domain_code.endswith("permission_denied"):
            raise PermissionDenied(details) from exc
        error = APIException(
            {"code": exc.domain_code, "detail": str(exc), "issues": details}
        )
        error.status_code = 409 if any(
            issue.code.endswith("conflict")
            or issue.code.endswith("finalized")
            or issue.code.startswith("stale_")
            for issue in exc.result.errors
        ) else 400
        raise error from exc
    details = [
        {"code": issue.code, "detail": issue.message, "context": issue.details}
        for issue in exc.result.errors
    ]
    error = APIException(
        {"code": exc.domain_code, "detail": str(exc), "issues": details}
    )
    error.status_code = 400
    raise error from exc


def _approval_queryset():
    return ApprovalRequest.objects.select_related(
        "requester",
        "reviewer",
        "target_mpa",
        "target_mpa__archived_by",
        "target_spatial_component",
        "target_spatial_component__mpa",
        "target_boundary_version",
        "target_boundary_version__spatial_component",
        "target_boundary_version__spatial_component__mpa",
        "target_ordinance",
    )


class ApprovalListCreateView(GenericAPIView):
    permission_classes = [IsAdminOrStaff]
    pagination_class = OperationalPageNumberPagination

    def get(self, request):
        filter_params = request.query_params.copy()
        paginator = self.paginator
        if paginator is not None:
            for parameter in (
                paginator.page_query_param,
                paginator.page_size_query_param,
            ):
                if parameter:
                    filter_params.pop(parameter, None)
        filters = ApprovalListFilters(data=filter_params)
        filters.is_valid(raise_exception=True)
        queryset = _approval_queryset()
        if request.user.role_code != "admin":
            queryset = queryset.filter(requester_id=request.user.user_id)
        if "status" in filters.validated_data:
            queryset = queryset.filter(status=filters.validated_data["status"])
        if "request_type" in filters.validated_data:
            queryset = queryset.filter(
                request_type=filters.validated_data["request_type"]
            )
        if "action" in filters.validated_data:
            queryset = queryset.filter(action=filters.validated_data["action"])
        if request.user.role_code == "admin":
            queryset = queryset.order_by(
                Case(
                    When(status="pending", then=Value(0)),
                    default=Value(1),
                    output_field=IntegerField(),
                ),
                "submitted_at",
                "approval_request_id",
            )
        else:
            queryset = queryset.order_by("-submitted_at", "approval_request_id")
        page = self.paginate_queryset(queryset)
        data = ApprovalRequestSerializer(page, many=True).data
        return self.get_paginated_response(data)

    def post(self, request):
        serializer = ApprovalSubmissionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            created = submit_approval_request(
                requester=request.user,
                request_type=data["request_type"],
                action=data["action"],
                proposed_payload=data.get("proposed_payload", {}),
                target_mpa_id=data.get("target_mpa_id"),
                target_spatial_component_id=data.get("target_spatial_component_id"),
                target_boundary_version_id=data.get("target_boundary_version_id"),
                target_ordinance_id=data.get("target_ordinance_id"),
                reason=data.get("reason"),
            )
        except DomainValidationError as exc:
            _service_error(exc)
        created = _approval_queryset().get(pk=created.pk)
        return Response(ApprovalRequestSerializer(created).data, status=201)


class BoundaryDraftSubmissionView(APIView):
    permission_classes = [IsAdminOrStaff]

    def post(self, request, boundary_version_id):
        try:
            _, created = submit_boundary_draft(
                boundary_version_id=boundary_version_id,
                requester=request.user,
            )
        except BoundaryDraftPermissionError as exc:
            raise PermissionDenied(
                {"code": exc.domain_code, "detail": str(exc)}
            ) from exc
        except BoundaryVersionConflict as exc:
            error = APIException(
                {"code": "boundary_submission_conflict", "detail": str(exc)}
            )
            error.status_code = 409
            raise error from exc
        except DomainValidationError as exc:
            _service_error(exc)
        if created is None:
            raise NotFound({"code": "boundary_version_not_found"})
        created = _approval_queryset().get(pk=created.pk)
        return Response(ApprovalRequestSerializer(created).data, status=201)


class ApprovalDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get(self, request, request_id):
        queryset = _approval_queryset()
        if request.user.role_code != "admin":
            queryset = queryset.filter(requester_id=request.user.user_id)
        instance = get_object_or_404(queryset, pk=request_id)
        return Response(
            ApprovalRequestSerializer(
                instance,
                context={
                    "include_geometry": True,
                    # Staff only ever reach their own requests, and never the internal storage details of a snapshot.
                    "redact_internal": request.user.role_code != "admin",
                },
            ).data
        )


class ApprovalDecisionView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, request_id):
        serializer = ApprovalDecisionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            instance = approve_request(
                request_id,
                request.user,
                **serializer.validated_data,
            )
        except DomainValidationError as exc:
            _service_error(exc)
        instance = _approval_queryset().get(pk=instance.pk)
        return Response(ApprovalRequestSerializer(instance).data)


class ApprovalRejectionView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, request_id):
        serializer = ApprovalRejectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            instance = reject_request(
                request_id,
                request.user,
                serializer.validated_data["reason"],
            )
        except DomainValidationError as exc:
            _service_error(exc)
        instance = _approval_queryset().get(pk=instance.pk)
        return Response(ApprovalRequestSerializer(instance).data)
