from django.http import Http404
from rest_framework.generics import GenericAPIView
from rest_framework.exceptions import APIException, NotFound, PermissionDenied
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.domain.selectors import meat as meat_selectors
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.meat import (
    MeatAssessmentConflict,
    MeatAssessmentPermissionError,
    create_meat_draft,
    return_meat_assessment,
    review_meat_assessment,
    save_meat_responses,
    set_meat_assessment_lifecycle,
    submit_meat_assessment,
    update_meat_assessment,
)
from apps.identity.permissions import IsAdmin, IsAdminOrStaff, IsStaff
from .public_mpa_views import public_mpa_payload
from .system_settings import public_assessment_dates_shown
from .pagination import OperationalPageNumberPagination

from .meat_serializers import (
    EmptyMeatCommandSerializer,
    MeatAssessmentCreateSerializer,
    MeatAssessmentListQuerySerializer,
    MeatLifecycleSerializer,
    MeatAssessmentReadSerializer,
    MeatAssessmentUpdateSerializer,
    MeatItemReadSerializer,
    MeatResponsesWriteSerializer,
    MeatReturnSerializer,
    PublicMeatAssessmentSerializer,
)


def _command_error(exc):
    if isinstance(exc, MeatAssessmentPermissionError):
        raise PermissionDenied({"code": "meat_permission_denied", "detail": str(exc)}) from exc
    if isinstance(exc, MeatAssessmentConflict):
        error = APIException({"code": getattr(exc, "code", "meat_assessment_conflict"), "detail": str(exc)})
        error.status_code = 409
        raise error from exc
    if isinstance(exc, DomainValidationError):
        issues = [
            {"code": issue.code, "detail": issue.message, "context": issue.details}
            for issue in exc.result.errors
        ]
        error = APIException(
            {"code": exc.domain_code, "detail": str(exc), "issues": issues}
        )
        error.status_code = 400
        raise error from exc
    raise exc


class MeatItemListView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get(self, request):
        items = meat_selectors.list_meat_items()
        return Response(MeatItemReadSerializer(items, many=True).data)


class MeatAssessmentListCreateView(GenericAPIView):
    permission_classes = [IsAdminOrStaff]
    pagination_class = OperationalPageNumberPagination

    def get_permissions(self):
        if self.request.method == "POST":
            return [IsStaff()]
        return super().get_permissions()

    def get(self, request):
        filters = MeatAssessmentListQuerySerializer(data=request.query_params)
        filters.is_valid(raise_exception=True)
        assessments = meat_selectors.list_meat_assessments(
            actor=request.user,
            lifecycle=filters.validated_data.get("lifecycle"),
            status=filters.validated_data.get("status"),
        )
        page = self.paginate_queryset(assessments)
        data = MeatAssessmentReadSerializer(page, many=True).data
        return self.get_paginated_response(data)

    def post(self, request):
        serializer = MeatAssessmentCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            assessment = create_meat_draft(
                actor=request.user,
                **serializer.validated_data,
            )
        except (DomainValidationError, MeatAssessmentConflict, MeatAssessmentPermissionError) as exc:
            _command_error(exc)
        assessment = meat_selectors.get_meat_assessment(
            assessment.assessment_id
        ).get()
        return Response(MeatAssessmentReadSerializer(assessment).data, status=201)


class MeatAssessmentDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get_permissions(self):
        if self.request.method == "PATCH":
            return [IsStaff()]
        return super().get_permissions()

    def get(self, request, assessment_id):
        queryset = meat_selectors.get_meat_assessment(assessment_id)
        if request.user.role_code != "admin":
            queryset = queryset.filter(submitted_by_id=request.user.user_id)
        assessment = queryset.first()
        if assessment is None:
            raise Http404
        return Response(MeatAssessmentReadSerializer(assessment).data)

    def patch(self, request, assessment_id):
        serializer = MeatAssessmentUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_meat_assessment(
                assessment_id=assessment_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (DomainValidationError, MeatAssessmentConflict, MeatAssessmentPermissionError) as exc:
            _command_error(exc)
        if updated is None:
            raise Http404
        instance = meat_selectors.get_meat_assessment(updated.assessment_id).get()
        return Response(MeatAssessmentReadSerializer(instance).data)


class MeatAssessmentResponsesView(APIView):
    permission_classes = [IsStaff]

    def put(self, request, assessment_id):
        serializer = MeatResponsesWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = save_meat_responses(
                assessment_id=assessment_id,
                actor=request.user,
                responses=serializer.validated_data["responses"],
            )
        except (DomainValidationError, MeatAssessmentConflict, MeatAssessmentPermissionError) as exc:
            _command_error(exc)
        if updated is None:
            raise Http404
        instance = meat_selectors.get_meat_assessment(updated.assessment_id).get()
        return Response(MeatAssessmentReadSerializer(instance).data)


class MeatAssessmentSubmitView(APIView):
    permission_classes = [IsStaff]

    def post(self, request, assessment_id):
        EmptyMeatCommandSerializer(data=request.data).is_valid(raise_exception=True)
        try:
            updated = submit_meat_assessment(
                assessment_id=assessment_id,
                actor=request.user,
            )
        except (DomainValidationError, MeatAssessmentConflict, MeatAssessmentPermissionError) as exc:
            _command_error(exc)
        if updated is None:
            raise Http404
        instance = meat_selectors.get_meat_assessment(updated.assessment_id).get()
        return Response(MeatAssessmentReadSerializer(instance).data)


class MeatAssessmentReturnView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, assessment_id):
        serializer = MeatReturnSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = return_meat_assessment(
                assessment_id=assessment_id,
                actor=request.user,
                reason=serializer.validated_data["reason"],
            )
        except (DomainValidationError, MeatAssessmentConflict, MeatAssessmentPermissionError) as exc:
            _command_error(exc)
        if updated is None:
            raise Http404
        instance = meat_selectors.get_meat_assessment(updated.assessment_id).get()
        return Response(MeatAssessmentReadSerializer(instance).data)


class MeatAssessmentReviewView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, assessment_id):
        EmptyMeatCommandSerializer(data=request.data).is_valid(raise_exception=True)
        try:
            updated = review_meat_assessment(
                assessment_id=assessment_id,
                actor=request.user,
            )
        except (DomainValidationError, MeatAssessmentConflict, MeatAssessmentPermissionError) as exc:
            _command_error(exc)
        if updated is None:
            raise Http404
        instance = meat_selectors.get_meat_assessment(updated.assessment_id).get()
        return Response(MeatAssessmentReadSerializer(instance).data)


class MeatAssessmentLifecycleView(APIView):
    """POST deactivate/ or reactivate/ (Admin only). The workflow status is never changed."""

    permission_classes = [IsAdmin]
    target = None

    def post(self, request, assessment_id):
        serializer = MeatLifecycleSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = set_meat_assessment_lifecycle(
                assessment_id=assessment_id,
                actor=request.user,
                target=self.target,
                reason=serializer.validated_data["reason"],
            )
        except (DomainValidationError, MeatAssessmentConflict, MeatAssessmentPermissionError) as exc:
            _command_error(exc)
        if updated is None:
            raise Http404
        instance = meat_selectors.get_meat_assessment(updated.assessment_id).get()
        return Response(MeatAssessmentReadSerializer(instance).data)


class MeatAssessmentDeactivateView(MeatAssessmentLifecycleView):
    target = "inactive"


class MeatAssessmentReactivateView(MeatAssessmentLifecycleView):
    target = "active"


def _public_mpa_ids():
    """The MPAs GET /public/mpas/ discloses: public MEAT results are limited to them."""
    return {str(item["id"]) for item in public_mpa_payload()}


class PublicLatestMeatAssessmentView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, mpa_id):
        assessments = meat_selectors.latest_reviewed_meat_assessments(
            mpa_id=mpa_id, mpa_ids=_public_mpa_ids()
        )
        assessment = assessments.first()
        if assessment is None:
            raise NotFound({"code": "reviewed_meat_assessment_not_found"})
        return Response(
            PublicMeatAssessmentSerializer(
                assessment, context={"show_assessment_dates": public_assessment_dates_shown()}
            ).data
        )


class PublicLatestMeatAssessmentListView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        latest_by_mpa = {}
        for assessment in meat_selectors.latest_reviewed_meat_assessments(
            mpa_ids=_public_mpa_ids()
        ):
            latest_by_mpa.setdefault(assessment.mpa_id, assessment)
        return Response(
            PublicMeatAssessmentSerializer(
                list(latest_by_mpa.values()),
                many=True,
                context={"show_assessment_dates": public_assessment_dates_shown()},
            ).data
        )
