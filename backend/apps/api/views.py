from django.db import transaction
from django.db.models import Q
from django.conf import settings
from django.http import Http404
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.exceptions import APIException, NotFound, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.domain.models import (
    Mpa,
    MpaSpatialComponent,
    Ordinance,
    OrdinanceMpa,
    SourceDocument,
)
from apps.domain.services.approvals.errors import ApprovalWorkflowError
from apps.domain.services.approvals.mpa_operations import (
    direct_edit_declared_area_provenance,
)
from apps.domain.services.approvals.mpa_create_operation import (
    check_new_mpa_identity,
)
from apps.domain.services.approvals.visibility import (
    apply_with_public_visibility_check,
)
from apps.domain.models.enums import (
    MpaStatus,
    OrdinanceLegalStatus,
    OrdinanceLifecycleStatus,
    SpatialComponentStatus,
)
from apps.domain.selectors import legal
from apps.domain.services.spatial import calculate_current_extents
from apps.domain.selectors import ecosystems as ecosystem_selectors
from apps.domain.selectors import mpas as mpa_selectors
from apps.domain.selectors import ordinances as ordinance_selectors
from apps.domain.selectors import spatial as spatial_selectors
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.lifecycle_commands import (
    LifecyclePermissionDenied,
    LifecycleStateConflict,
    LifecycleTargetMissing,
    admin_set_component_lifecycle,
    admin_set_mpa_lifecycle,
)
from apps.domain.services.mpas import (
    ArchivedMpaMetadataConflict,
    create_mpa,
    update_mpa,
)
from apps.domain.services.manual_mpa_entry import create_manual_mpa_entry
from apps.domain.services.spatial_components import (
    ComponentMetadataConflict,
    create_spatial_component,
    update_spatial_component,
)
from apps.domain.services.boundary_versions import (
    BoundaryApplicationPermissionError,
    BoundaryDraftPermissionError,
    BoundaryVersionConflict,
    apply_boundary_as_admin,
    create_boundary_draft,
    update_boundary_draft,
)
from apps.domain.services.ecosystems import (
    EcosystemRecordConflict,
    create_ecosystem_record,
    unverify_ecosystem_record,
    update_ecosystem_record,
    verify_ecosystem_record,
)
from apps.domain.services.ordinance_commands import (
    OrdinanceCommandConflict,
    amend_ordinance,
    correct_ordinance,
    create_ordinance,
    delete_ordinance,
    force_delete_ordinance,
    list_ordinance_sections,
    reactivate_ordinance,
    repeal_ordinance,
    replace_ordinance,
    retire_ordinance,
)
from apps.identity.permissions import IsAdmin, IsAdminOrStaff
from apps.identity.passwords import verify_password

from .pagination import OperationalPageNumberPagination
from .serializers import (
    BoundaryDetailSerializer,
    BoundaryDraftCreateSerializer,
    BoundaryDraftUpdateSerializer,
    BoundaryHistorySerializer,
    ComponentDetailSerializer,
    ComponentSummarySerializer,
    MpaDetailSerializer,
    MpaListSerializer,
    MpaCreateSerializer,
    MpaUpdateSerializer,
    ManualMpaEntryCreateSerializer,
    SpatialComponentCreateSerializer,
    SpatialComponentUpdateSerializer,
    EcosystemRecordCreateSerializer,
    EcosystemRecordListFilters,
    EcosystemRecordReadSerializer,
    EcosystemVerificationCommandSerializer,
    EcosystemRecordUpdateSerializer,
    OrdinanceDetailSerializer,
    OrdinanceDeleteSerializer,
    OrdinanceForceDeleteSerializer,
    OrdinanceAggregateWriteSerializer,
    OrdinanceLegalLayerWriteSerializer,
    OrdinanceListSerializer,
    OrdinanceRelationshipSerializer,
    OrdinanceRuleSerializer,
    OrdinanceAssociationWriteSerializer,
    OrdinanceAssociationUpdateSerializer,
    OrdinanceSectionReadSerializer,
    OrdinanceSectionWriteSerializer,
    OrdinanceSectionUpdateSerializer,
    OrdinanceRuleWriteSerializer,
    OrdinanceRuleUpdateSerializer,
    OrdinanceCorrectionSerializer,
    OrdinanceRelationshipWriteSerializer,
    OrdinanceRelationshipUpdateSerializer,
    OrdinanceRetirementSerializer,
    LifecycleReasonOptionalSerializer,
    LifecycleReasonRequiredSerializer,
    OrdinanceMpaLinkSerializer,
)


def _legal_resolution_as_of(request):
    value = request.query_params.get("as_of")
    if value is None:
        return None
    try:
        return serializers.DateField().run_validation(value)
    except ValidationError as exc:
        raise ValidationError({"as_of": exc.detail}) from exc


class MpaListFilters(serializers.Serializer):
    status = serializers.ChoiceField(required=False, choices=MpaStatus.choices)
    lifecycle_status = serializers.ChoiceField(
        required=False, choices=(("active", "Active"), ("archived", "Archived"))
    )
    mpa_type = serializers.CharField(required=False, max_length=64, trim_whitespace=True)
    barangay = serializers.CharField(required=False, max_length=255, trim_whitespace=True)
    search = serializers.CharField(
        required=False,
        max_length=settings.API_MAX_SEARCH_QUERY_LENGTH,
        trim_whitespace=True,
    )
    ordering = serializers.ChoiceField(
        required=False, choices=(("name", "Name"), ("-name", "Name descending"))
    )


class ComponentListFilters(serializers.Serializer):
    lifecycle_status = serializers.ChoiceField(
        required=False, choices=SpatialComponentStatus.choices
    )


class OrdinanceListFilters(serializers.Serializer):
    # Filters the RECORDED (stored) status, exactly as before.
    legal_status = serializers.ChoiceField(
        required=False, choices=OrdinanceLegalStatus.choices
    )
    # Filters the DERIVED effect of recorded amend/replace/repeal relationships as of ``as_of`` (default today).
    # ``scheduled`` selects ordinances with a future-dated incoming event, whatever their current effect.
    legal_effect = serializers.ChoiceField(
        required=False,
        choices=tuple((value, value) for value in (*legal.LEGAL_EFFECT_STATES, "scheduled")),
    )
    as_of = serializers.DateField(required=False)
    lifecycle_status = serializers.ChoiceField(
        required=False, choices=OrdinanceLifecycleStatus.choices
    )
    search = serializers.CharField(
        required=False,
        max_length=settings.API_MAX_SEARCH_QUERY_LENGTH,
        trim_whitespace=True,
    )
    mpa_id = serializers.UUIDField(required=False)


class RuleListFilters(serializers.Serializer):
    spatial_component_id = serializers.UUIDField(required=False)


class PaginatedOperationalListView(GenericAPIView):
    permission_classes = [IsAdminOrStaff]
    pagination_class = OperationalPageNumberPagination

    def respond_with_page(self, request, queryset, serializer_class, context=None):
        page = self.paginate_queryset(queryset)
        serializer = serializer_class(
            page,
            many=True,
            context=context or self.get_serializer_context(),
        )
        return self.get_paginated_response(serializer.data)


def _validated_filters(serializer_class, query_params):
    serializer = serializer_class(data=query_params)
    serializer.is_valid(raise_exception=True)
    return serializer.validated_data


def _mpa_command_validation_error(exc):
    issues = [
        {"code": issue.code, "detail": issue.message, "context": issue.details}
        for issue in exc.result.errors
    ]
    error = APIException({
        "code": exc.domain_code,
        "detail": str(exc),
        "issues": issues,
    })
    error.status_code = 400
    raise error from exc


def _component_command_validation_error(exc):
    issues = [
        {"code": issue.code, "detail": issue.message, "context": issue.details}
        for issue in exc.result.errors
    ]
    error = APIException({
        "code": exc.domain_code,
        "detail": str(exc),
        "issues": issues,
    })
    error.status_code = 400
    raise error from exc


def _split_request_field(data, field):
    """Separate a proposal-safeguard field from a strict serializer payload."""
    payload = dict(data.items()) if hasattr(data, "items") else data
    if not isinstance(payload, dict):
        return payload, None
    payload = dict(payload)
    return payload, payload.pop(field, None)


def _safeguard_error(exc):
    """Same body shape as approval decisions: {code, detail, issues}."""
    issues = [
        {"code": issue.code, "detail": issue.message, "context": issue.details}
        for issue in exc.result.errors
    ]
    error = APIException({"code": exc.domain_code, "detail": str(exc), "issues": issues})
    error.status_code = 409 if any(issue["code"].endswith("conflict") for issue in issues) else 400
    raise error from exc


def _ordinance_command_error(exc):
    if isinstance(exc, OrdinanceCommandConflict):
        error = APIException({"code": "ordinance_command_conflict", "detail": str(exc)})
        error.status_code = 409
        raise error from exc
    if isinstance(exc, DomainValidationError):
        issues = [
            {"code": issue.code, "detail": issue.message, "context": issue.details}
            for issue in exc.result.errors
        ]
        error = APIException({
            "code": exc.domain_code,
            "detail": str(exc),
            "issues": issues,
        })
        error.status_code = 400
        raise error from exc
    raise exc


def _ecosystem_command_error(exc):
    if isinstance(exc, EcosystemRecordConflict):
        error = APIException({"code": "ecosystem_record_conflict", "detail": str(exc)})
        error.status_code = 409
        raise error from exc
    if isinstance(exc, DomainValidationError):
        issues = [
            {"code": issue.code, "detail": issue.message, "context": issue.details}
            for issue in exc.result.errors
        ]
        error = APIException({
            "code": exc.domain_code,
            "detail": str(exc),
            "issues": issues,
        })
        error.status_code = 400
        raise error from exc
    raise exc


class MpaListView(PaginatedOperationalListView):
    def get_permissions(self):
        if self.request.method == "POST":
            return [IsAdmin()]
        return super().get_permissions()

    def get(self, request):
        filters = _validated_filters(MpaListFilters, request.query_params)
        queryset = mpa_selectors.list_mpas()
        if "status" in filters:
            queryset = queryset.filter(status=filters["status"])
        if filters.get("lifecycle_status") == "active":
            queryset = queryset.exclude(status="archived").filter(
                archived_at__isnull=True
            )
        elif filters.get("lifecycle_status") == "archived":
            queryset = queryset.filter(
                Q(status="archived") | Q(archived_at__isnull=False)
            )
        if "mpa_type" in filters:
            queryset = queryset.filter(mpa_type=filters["mpa_type"])
        if "barangay" in filters:
            queryset = queryset.filter(barangay=filters["barangay"])
        if "search" in filters:
            queryset = queryset.filter(
                Q(name__icontains=filters["search"])
                | Q(barangay__icontains=filters["search"])
            )
        if filters.get("ordering") == "-name":
            queryset = queryset.order_by("-name", "mpa_id")
        page = self.paginate_queryset(queryset)
        page_items = list(page)
        context = self.get_serializer_context()
        context["primary_ordinance_status_by_mpa"] = (
            legal.primary_ordinance_status_for_mpas(
                [mpa.mpa_id for mpa in page_items]
            )
        )
        # One batched statement for the whole page (no per-MPA queries).
        context["calculated_extent_by_mpa"] = calculate_current_extents(
            [mpa.mpa_id for mpa in page_items]
        )
        serializer = MpaListSerializer(page_items, many=True, context=context)
        return self.get_paginated_response(serializer.data)

    def post(self, request):
        serializer = MpaCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = create_mpa(actor=request.user, **serializer.validated_data)
        except DomainValidationError as exc:
            _mpa_command_validation_error(exc)
        instance = get_object_or_404(mpa_selectors.get_mpa(created.mpa_id))
        context = self.get_serializer_context()
        context["primary_ordinance_status_by_mpa"] = (
            legal.primary_ordinance_status_for_mpas([instance.mpa_id])
        )
        context["calculated_extent_by_mpa"] = calculate_current_extents([instance.mpa_id])
        return Response(MpaDetailSerializer(instance, context=context).data, status=201)


class ManualMpaEntryCreateView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request):
        # The distinct-MPA confirmation is a safeguard flag, not entry data (same as Staff proposals).
        data, confirm_distinct = _split_request_field(request.data, "confirm_distinct_mpa")
        if confirm_distinct is not None and not isinstance(confirm_distinct, bool):
            raise ValidationError({"confirm_distinct_mpa": "Must be true or false."})
        serializer = ManualMpaEntryCreateSerializer(data=data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        try:
            with transaction.atomic():
                # Same MPA identity rule as Staff mpa/create proposals.
                check_new_mpa_identity(values["mpa"], confirmed=bool(confirm_distinct))
                result = create_manual_mpa_entry(
                    actor=request.user,
                    mpa_values=values["mpa"],
                    ordinance_values=values["ordinance"],
                    adoption_date=values.get("adoption_date"),
                    approval_date=values.get("approval_date"),
                    components=values["components"],
                    ecosystems=values.get("ecosystems", []),
                    rules=values.get("rules", []),
                )
        except ApprovalWorkflowError as exc:
            _safeguard_error(exc)
        except DomainValidationError as exc:
            _mpa_command_validation_error(exc)
        except (OrdinanceCommandConflict, ComponentMetadataConflict, BoundaryVersionConflict, EcosystemRecordConflict) as exc:
            error = APIException({"code": "manual_mpa_entry_conflict", "detail": str(exc)})
            error.status_code = 409
            raise error from exc
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        return Response(
            {
                "mpa_id": result["mpa_id"],
                "ordinance_id": result["ordinance_id"],
                "component_ids": result["component_ids"],
            },
            status=201,
        )


class MpaDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get_permissions(self):
        if self.request.method == "PATCH":
            return [IsAdmin()]
        return super().get_permissions()

    def get(self, request, mpa_id):
        instance = get_object_or_404(mpa_selectors.get_mpa(mpa_id))
        context = {"request": request}
        context["primary_ordinance_status_by_mpa"] = (
            legal.primary_ordinance_status_for_mpas([instance.mpa_id])
        )
        context["calculated_extent_by_mpa"] = calculate_current_extents([instance.mpa_id])
        return Response(MpaDetailSerializer(instance, context=context).data)

    def patch(self, request, mpa_id):
        data, area_source = _split_request_field(request.data, "declared_area_source")
        serializer = MpaUpdateSerializer(data=data)
        serializer.is_valid(raise_exception=True)
        try:
            with transaction.atomic():
                current = Mpa.objects.select_for_update().filter(
                    pk=mpa_id, deleted_at__isnull=True
                ).first()
                provenance = None
                if current is not None and "declared_area_ha" in serializer.validated_data:
                    # Same legal-source rule as Staff proposals (Phase 2B).
                    provenance = direct_edit_declared_area_provenance(
                        area_source,
                        mpa=current,
                        new_value=serializer.validated_data["declared_area_ha"],
                    )
                updated = update_mpa(
                    mpa_id=mpa_id,
                    actor=request.user,
                    provenance=provenance,
                    **serializer.validated_data,
                )
        except ApprovalWorkflowError as exc:
            _safeguard_error(exc)
        except ArchivedMpaMetadataConflict as exc:
            error = APIException({
                "code": "mpa_archived_metadata_conflict",
                "detail": str(exc),
            })
            error.status_code = 409
            raise error from exc
        except DomainValidationError as exc:
            _mpa_command_validation_error(exc)
        if updated is None:
            raise Http404
        instance = get_object_or_404(mpa_selectors.get_mpa(updated.mpa_id))
        context = {"request": request}
        context["primary_ordinance_status_by_mpa"] = (
            legal.primary_ordinance_status_for_mpas([instance.mpa_id])
        )
        context["calculated_extent_by_mpa"] = calculate_current_extents([instance.mpa_id])
        return Response(MpaDetailSerializer(instance, context=context).data)


class EcosystemRecordListView(PaginatedOperationalListView):
    def get(self, request):
        filters = _validated_filters(
            EcosystemRecordListFilters,
            request.query_params,
        )
        return self.respond_with_page(
            request,
            ecosystem_selectors.list_ecosystem_records(
                mpa_id=filters.get("mpa_id"),
            ),
            EcosystemRecordReadSerializer,
        )


class EcosystemRecordCreateView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, mpa_id):
        serializer = EcosystemRecordCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = create_ecosystem_record(
                mpa_id=mpa_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (EcosystemRecordConflict, DomainValidationError) as exc:
            _ecosystem_command_error(exc)
        if created is None:
            raise Http404
        instance = get_object_or_404(
            ecosystem_selectors.get_ecosystem_record(created.ecosystem_record_id)
        )
        return Response(EcosystemRecordReadSerializer(instance).data, status=201)


class EcosystemRecordDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get_permissions(self):
        if self.request.method == "PATCH":
            return [IsAdmin()]
        return super().get_permissions()

    def get(self, request, record_id):
        instance = get_object_or_404(ecosystem_selectors.get_ecosystem_record(record_id))
        return Response(EcosystemRecordReadSerializer(instance).data)

    def patch(self, request, record_id):
        serializer = EcosystemRecordUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_ecosystem_record(
                record_id=record_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (EcosystemRecordConflict, DomainValidationError) as exc:
            _ecosystem_command_error(exc)
        if updated is None:
            raise Http404
        instance = get_object_or_404(
            ecosystem_selectors.get_ecosystem_record(updated.ecosystem_record_id)
        )
        return Response(EcosystemRecordReadSerializer(instance).data)


class _EcosystemVerificationView(APIView):
    """Admin-only release marker commands (POST, empty body)."""

    permission_classes = [IsAdmin]
    command = None

    def post(self, request, record_id):
        EcosystemVerificationCommandSerializer(data=request.data).is_valid(raise_exception=True)
        try:
            changed = type(self).command(record_id=record_id, actor=request.user)
        except (EcosystemRecordConflict, DomainValidationError) as exc:
            _ecosystem_command_error(exc)
        if changed is None:
            raise Http404
        instance = get_object_or_404(
            ecosystem_selectors.get_ecosystem_record(changed.ecosystem_record_id)
        )
        return Response(EcosystemRecordReadSerializer(instance).data)


class EcosystemRecordVerifyView(_EcosystemVerificationView):
    command = staticmethod(verify_ecosystem_record)


class EcosystemRecordUnverifyView(_EcosystemVerificationView):
    command = staticmethod(unverify_ecosystem_record)


class MpaComponentListView(PaginatedOperationalListView):
    def get_permissions(self):
        if self.request.method == "POST":
            return [IsAdmin()]
        return super().get_permissions()

    def get(self, request, mpa_id):
        if not mpa_selectors.list_mpas().filter(mpa_id=mpa_id).exists():
            raise Http404
        filters = _validated_filters(ComponentListFilters, request.query_params)
        queryset = spatial_selectors.list_components(mpa_id)
        if filters.get("lifecycle_status"):
            queryset = queryset.filter(status=filters["lifecycle_status"])
        return self.respond_with_page(
            request, queryset, ComponentSummarySerializer
        )

    def post(self, request, mpa_id):
        data, acknowledgement = _split_request_field(
            request.data, "public_visibility_acknowledgement"
        )
        serializer = SpatialComponentCreateSerializer(data=data)
        serializer.is_valid(raise_exception=True)
        try:
            created, _ = apply_with_public_visibility_check(
                mpa_id=mpa_id,
                acknowledgement=acknowledgement,
                actor=request.user,
                apply=lambda: create_spatial_component(
                    mpa_id=mpa_id,
                    actor=request.user,
                    **serializer.validated_data,
                ),
            )
        except ApprovalWorkflowError as exc:
            _safeguard_error(exc)
        except ComponentMetadataConflict as exc:
            error = APIException({
                "code": "component_metadata_conflict",
                "detail": str(exc),
            })
            error.status_code = 409
            raise error from exc
        except DomainValidationError as exc:
            _component_command_validation_error(exc)
        if created is None:
            raise Http404
        instance = get_object_or_404(
            spatial_selectors.get_component(created.spatial_component_id)
        )
        return Response(ComponentDetailSerializer(instance).data, status=201)


class ComponentDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get_permissions(self):
        if self.request.method == "PATCH":
            return [IsAdmin()]
        return super().get_permissions()

    def get(self, request, component_id):
        instance = get_object_or_404(spatial_selectors.get_component(component_id))
        return Response(ComponentDetailSerializer(instance).data)

    def patch(self, request, component_id):
        data, acknowledgement = _split_request_field(
            request.data, "public_visibility_acknowledgement"
        )
        serializer = SpatialComponentUpdateSerializer(data=data)
        serializer.is_valid(raise_exception=True)
        mpa_id = (
            MpaSpatialComponent.objects.filter(pk=component_id)
            .values_list("mpa_id", flat=True)
            .first()
        )
        try:
            updated, _ = apply_with_public_visibility_check(
                mpa_id=mpa_id,
                acknowledgement=acknowledgement,
                actor=request.user,
                apply=lambda: update_spatial_component(
                    component_id=component_id,
                    actor=request.user,
                    **serializer.validated_data,
                ),
            )
        except ApprovalWorkflowError as exc:
            _safeguard_error(exc)
        except ComponentMetadataConflict as exc:
            error = APIException({
                "code": "component_metadata_conflict",
                "detail": str(exc),
            })
            error.status_code = 409
            raise error from exc
        except DomainValidationError as exc:
            _component_command_validation_error(exc)
        if updated is None:
            raise Http404
        instance = get_object_or_404(
            spatial_selectors.get_component(updated.spatial_component_id)
        )
        return Response(ComponentDetailSerializer(instance).data)


class BoundaryHistoryView(PaginatedOperationalListView):
    def post(self, request, component_id):
        serializer = BoundaryDraftCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = create_boundary_draft(
                component_id=component_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except BoundaryVersionConflict as exc:
            error = APIException({"code": "boundary_draft_conflict", "detail": str(exc)})
            error.status_code = 409
            raise error from exc
        except ValueError as exc:
            raise ValidationError({"geometry": str(exc)}) from exc
        except DomainValidationError as exc:
            _component_command_validation_error(exc)
        if created is None:
            raise Http404
        instance = get_object_or_404(
            spatial_selectors.get_boundary_version(created.boundary_version_id)
        )
        return Response(BoundaryDetailSerializer(instance).data, status=201)

    def get(self, request, component_id):
        get_object_or_404(spatial_selectors.get_component(component_id))
        queryset = spatial_selectors.list_boundary_history(component_id)
        return self.respond_with_page(
            request, queryset, BoundaryHistorySerializer
        )


class BoundaryApplicationView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, component_id=None, boundary_version_id=None):
        if component_id is not None:
            serializer = BoundaryDraftCreateSerializer(data=request.data)
            status_code = 201
        else:
            serializer = BoundaryDraftUpdateSerializer(data=request.data)
            status_code = 200
        serializer.is_valid(raise_exception=True)
        try:
            applied = apply_boundary_as_admin(
                actor=request.user,
                component_id=component_id,
                boundary_version_id=boundary_version_id,
                fields_present=set(serializer.validated_data),
                **serializer.validated_data,
            )
        except BoundaryApplicationPermissionError as exc:
            raise PermissionDenied(str(exc)) from exc
        except BoundaryVersionConflict as exc:
            error = APIException(
                {"code": "boundary_application_conflict", "detail": str(exc)}
            )
            error.status_code = 409
            raise error from exc
        except ValueError as exc:
            raise ValidationError({"geometry": str(exc)}) from exc
        except DomainValidationError as exc:
            _component_command_validation_error(exc)
        if applied is None:
            raise Http404
        instance = get_object_or_404(
            spatial_selectors.get_boundary_version(applied.boundary_version_id)
        )
        return Response(BoundaryDetailSerializer(instance).data, status=status_code)


class BoundaryDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def patch(self, request, boundary_version_id):
        serializer = BoundaryDraftUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_boundary_draft(
                boundary_version_id=boundary_version_id,
                actor=request.user,
                fields_present=set(serializer.validated_data),
                **serializer.validated_data,
            )
        except BoundaryDraftPermissionError as exc:
            raise PermissionDenied(
                {"code": exc.domain_code, "detail": str(exc)}
            ) from exc
        except BoundaryVersionConflict as exc:
            error = APIException({"code": "boundary_draft_conflict", "detail": str(exc)})
            error.status_code = 409
            raise error from exc
        except ValueError as exc:
            raise ValidationError({"geometry": str(exc)}) from exc
        except DomainValidationError as exc:
            _component_command_validation_error(exc)
        if updated is None:
            raise Http404
        instance = get_object_or_404(
            spatial_selectors.get_boundary_version(updated.boundary_version_id)
        )
        return Response(BoundaryDetailSerializer(instance).data)

    def get(self, request, boundary_version_id):
        instance = get_object_or_404(
            spatial_selectors.get_boundary_version(boundary_version_id)
        )
        return Response(BoundaryDetailSerializer(instance).data)


class CurrentOperationalBoundaryView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get(self, request, component_id):
        get_object_or_404(spatial_selectors.get_component(component_id))
        instance = get_object_or_404(
            spatial_selectors.get_current_operational_boundary(component_id)
        )
        return Response(BoundaryDetailSerializer(instance).data)


class OrdinanceListView(PaginatedOperationalListView):
    def get_permissions(self):
        if self.request.method == "POST":
            return [IsAdmin()]
        return super().get_permissions()

    def post(self, request):
        serializer = OrdinanceAggregateWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = create_ordinance(actor=request.user, **serializer.validated_data)
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        instance = get_object_or_404(
            ordinance_selectors.get_ordinance(created.ordinance_id)
        )
        return Response(OrdinanceDetailSerializer(instance).data, status=201)

    def get(self, request):
        filters = _validated_filters(OrdinanceListFilters, request.query_params)
        queryset = ordinance_selectors.list_ordinances()
        if "legal_status" in filters:
            queryset = queryset.filter(legal_status=filters["legal_status"])
        if "lifecycle_status" in filters:
            queryset = queryset.filter(lifecycle_status=filters["lifecycle_status"])
        if "search" in filters:
            queryset = queryset.filter(
                Q(ordinance_number__icontains=filters["search"])
                | Q(title__icontains=filters["search"])
                | Q(issuing_body__icontains=filters["search"])
            )
        if "mpa_id" in filters:
            queryset = queryset.filter(mpa_links__mpa_id=filters["mpa_id"])
        as_of = filters.get("as_of")
        effects = None
        if "legal_effect" in filters:
            # Derived, so it is computed in Python from the same relationship rules and applied by id.
            wanted = filters["legal_effect"]
            effects = legal.legal_effects_for_ordinances(
                list(queryset.values_list("ordinance_id", flat=True)), as_of=as_of, include_mpa_scope=True
            )
            matching = [
                key for key, effect in effects.items()
                if (effect["scheduled_incoming_count"] > 0 if wanted == "scheduled" else effect["state"] == wanted)
            ]
            queryset = queryset.filter(ordinance_id__in=matching)
        page = list(self.paginate_queryset(queryset))
        page_keys = {str(item.ordinance_id) for item in page}
        page_effects = {key: value for key, value in (effects or {}).items() if key in page_keys} or (
            legal.legal_effects_for_ordinances(
                [item.ordinance_id for item in page], as_of=as_of,
                known={str(item.ordinance_id): item for item in page}, include_mpa_scope=True,
            )
        )
        context = self.get_serializer_context()
        context["legal_effects"] = page_effects
        context["legal_as_of"] = as_of
        return self.get_paginated_response(
            OrdinanceListSerializer(page, many=True, context=context).data
        )


class OrdinanceDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get_permissions(self):
        if self.request.method == "PATCH":
            return [IsAdmin()]
        return super().get_permissions()

    def patch(self, request, ordinance_id):
        return Response(
            {
                "code": "ordinance_correction_endpoint_required",
                "detail": (
                    "Generic Ordinance PATCH is deprecated. Use the corrections "
                    "endpoint with a reason and verified source."
                ),
            },
            status=410,
        )

    def get(self, request, ordinance_id):
        instance = get_object_or_404(
            ordinance_selectors.get_ordinance(ordinance_id)
        )
        linked_mpa_ids = [link.mpa_id for link in instance.api_mpa_links]
        resolution = legal.legal_resolutions_for_mpas(
            linked_mpa_ids, as_of=_legal_resolution_as_of(request)
        )
        return Response(
            OrdinanceDetailSerializer(
                instance,
                context={
                    "legal_resolution": resolution,
                    "legal_as_of": _legal_resolution_as_of(request),
                },
            ).data
        )


class OrdinanceDeleteView(APIView):
    permission_classes = [IsAdmin]

    def delete(self, request, ordinance_id):
        serializer = OrdinanceDeleteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        if not verify_password(
            serializer.validated_data["current_password"],
            request.user.password_hash,
        ):
            return Response(
                {
                    "code": "current_password_invalid",
                    "detail": "The current Admin password is incorrect.",
                },
                status=403,
            )
        try:
            deleted = delete_ordinance(
                ordinance_id=ordinance_id,
                actor=request.user,
                reason=serializer.validated_data["reason"],
                merge_into_ordinance_id=serializer.validated_data.get(
                    "merge_into_ordinance_id"
                ),
            )
        except OrdinanceCommandConflict as exc:
            _ordinance_command_error(exc)
        if deleted is None:
            raise Http404
        return Response(status=204)


class OrdinanceForceDeleteView(APIView):
    permission_classes = [IsAdmin]

    def delete(self, request, ordinance_id):
        serializer = OrdinanceForceDeleteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        if not verify_password(
            serializer.validated_data["current_password"],
            request.user.password_hash,
        ):
            return Response(
                {
                    "code": "current_password_invalid",
                    "detail": "The current Admin password is incorrect.",
                },
                status=403,
            )
        try:
            deleted = force_delete_ordinance(
                ordinance_id=ordinance_id,
                actor=request.user,
                reason=serializer.validated_data["reason"],
            )
        except OrdinanceCommandConflict as exc:
            _ordinance_command_error(exc)
        if deleted is None:
            raise Http404
        return Response(status=204)


class OrdinanceCorrectionView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, ordinance_id):
        serializer = OrdinanceCorrectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            corrected = correct_ordinance(
                ordinance_id=ordinance_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if corrected is None:
            raise Http404
        instance = get_object_or_404(
            ordinance_selectors.get_ordinance(corrected.ordinance_id)
        )
        linked_mpa_ids = [link.mpa_id for link in instance.api_mpa_links]
        resolution = legal.legal_resolutions_for_mpas(
            linked_mpa_ids, as_of=_legal_resolution_as_of(request)
        )
        return Response(
            OrdinanceDetailSerializer(
                instance,
                context={"legal_resolution": resolution},
            ).data
        )


class OrdinanceLegalLayerView(APIView):
    permission_classes = [IsAdmin]
    command = None

    def post(self, request, target_ordinance_id):
        serializer = OrdinanceLegalLayerWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = self.command(
                target_ordinance_id=target_ordinance_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if created is None:
            raise Http404
        instance = get_object_or_404(
            ordinance_selectors.get_ordinance(created.ordinance_id)
        )
        linked_mpa_ids = [link.mpa_id for link in instance.api_mpa_links]
        resolution = legal.legal_resolutions_for_mpas(linked_mpa_ids)
        return Response(
            OrdinanceDetailSerializer(
                instance,
                context={"legal_resolution": resolution},
            ).data,
            status=201,
        )


class OrdinanceAmendmentView(OrdinanceLegalLayerView):
    command = staticmethod(amend_ordinance)


class OrdinanceReplacementView(OrdinanceLegalLayerView):
    command = staticmethod(replace_ordinance)


class OrdinanceRepealView(OrdinanceLegalLayerView):
    command = staticmethod(repeal_ordinance)


class OrdinanceRelationshipListView(PaginatedOperationalListView):
    def get_permissions(self):
        if self.request.method == "POST":
            return [IsAdmin()]
        return super().get_permissions()

    def post(self, request, ordinance_id):
        return Response(
            {
                "code": "ordinance_correction_endpoint_required",
                "detail": (
                    "Relationship creation is unavailable outside a legal-layer "
                    "operation."
                ),
            },
            status=410,
        )

    def get(self, request, ordinance_id):
        if not Ordinance.objects.filter(
            ordinance_id=ordinance_id, deleted_at__isnull=True
        ).exists():
            raise Http404
        return self.respond_with_page(
            request,
            ordinance_selectors.list_ordinance_relationships(ordinance_id),
            OrdinanceRelationshipSerializer,
            context={"ordinance_id": ordinance_id},
        )


class OrdinanceRuleListView(PaginatedOperationalListView):
    def get_permissions(self):
        if self.request.method == "POST":
            return [IsAdmin()]
        return super().get_permissions()

    def post(self, request, ordinance_id):
        return Response(
            {
                "code": "ordinance_correction_endpoint_required",
                "detail": (
                    "Rules cannot be appended through the legacy child endpoint."
                ),
            },
            status=410,
        )

    def get(self, request, ordinance_id):
        if not Ordinance.objects.filter(
            ordinance_id=ordinance_id, deleted_at__isnull=True
        ).exists():
            raise Http404
        filters = _validated_filters(RuleListFilters, request.query_params)
        component_id = filters.get("spatial_component_id")
        if component_id is not None:
            component = get_object_or_404(
                MpaSpatialComponent.objects.only(
                    "spatial_component_id", "mpa_id"
                ),
                spatial_component_id=component_id,
            )
            if not OrdinanceMpa.objects.filter(
                ordinance_id=ordinance_id,
                mpa_id=component.mpa_id,
            ).exists():
                raise ValidationError(
                    {
                        "spatial_component_id": (
                            "The component is not associated with this ordinance's MPA."
                        )
                    }
                )
        queryset = ordinance_selectors.list_ordinance_rules(
            ordinance_id, component_id
        )
        return self.respond_with_page(
            request, queryset, OrdinanceRuleSerializer
        )


class OrdinanceMpaAssociationListView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, ordinance_id):
        return Response(
            {
                "code": "ordinance_correction_endpoint_required",
                "detail": (
                    "MPA associations must be changed through the audited "
                    "correction workflow."
                ),
            },
            status=410,
        )


class OrdinanceMpaAssociationDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, ordinance_id, mpa_id):
        return Response(
            {
                "code": "ordinance_correction_endpoint_required",
                "detail": (
                    "MPA associations must be changed through the audited "
                    "correction workflow."
                ),
            },
            status=410,
        )


class OrdinanceSectionListView(PaginatedOperationalListView):
    def get_permissions(self):
        if self.request.method == "POST":
            return [IsAdmin()]
        return super().get_permissions()

    def get(self, request, ordinance_id):
        if not Ordinance.objects.filter(
            ordinance_id=ordinance_id, deleted_at__isnull=True
        ).exists():
            raise Http404
        return self.respond_with_page(
            request,
            list_ordinance_sections(ordinance_id),
            OrdinanceSectionReadSerializer,
        )

    def post(self, request, ordinance_id):
        return Response(
            {
                "code": "ordinance_correction_endpoint_required",
                "detail": (
                    "Sections cannot be appended through the legacy child endpoint."
                ),
            },
            status=410,
        )


class OrdinanceSectionDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, ordinance_id, section_id):
        return Response(
            {
                "code": "ordinance_correction_endpoint_required",
                "detail": (
                    "Sections must be corrected through the audited aggregate "
                    "correction workflow."
                ),
            },
            status=410,
        )


class OrdinanceRuleDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, ordinance_id, rule_id):
        return Response(
            {
                "code": "ordinance_correction_endpoint_required",
                "detail": (
                    "Rules must be corrected through the audited aggregate "
                    "correction workflow."
                ),
            },
            status=410,
        )


class OrdinanceRelationshipDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, relationship_id):
        return Response(
            {
                "code": "ordinance_correction_endpoint_required",
                "detail": (
                    "Legal relationships can only change through a legal-layer "
                    "operation."
                ),
            },
            status=410,
        )


class OrdinanceSourceDocumentListView(APIView):
    """Read-only list of an ordinance's source documents (no storage keys).

    Lets Admin and Staff cite a verified source document in a correction.
    """

    permission_classes = [IsAdminOrStaff]

    def get(self, request, ordinance_id):
        if not Ordinance.objects.filter(pk=ordinance_id, deleted_at__isnull=True).exists():
            raise Http404
        documents = SourceDocument.objects.filter(ordinance_id=ordinance_id).order_by(
            "uploaded_at", "source_document_id"
        )
        return Response({
            "results": [
                {
                    "source_document_id": str(document.source_document_id),
                    "file_name": document.file_name,
                    "document_type": document.document_type,
                    "verification_status": document.verification_status,
                    "page_count": document.page_count,
                    "uploaded_at": document.uploaded_at.isoformat() if document.uploaded_at else None,
                }
                for document in documents
            ]
        })


def _lifecycle_command_error(exc):
    """Direct lifecycle failures: 403 not an Admin, 404 missing, 409 stale state, 400 rule violation."""
    issues = [
        {"code": issue.code, "detail": issue.message, "context": issue.details}
        for issue in exc.result.errors
    ]
    body = {"code": exc.domain_code, "detail": str(exc), "issues": issues}
    if isinstance(exc, LifecyclePermissionDenied):
        raise PermissionDenied(body) from exc
    if isinstance(exc, LifecycleTargetMissing):
        raise NotFound(body) from exc
    error = APIException(body)
    error.status_code = 409 if isinstance(exc, LifecycleStateConflict) or any(
        issue["code"].endswith("conflict") or issue["code"].startswith("stale_") for issue in issues
    ) else 400
    raise error from exc


class _MpaLifecycleView(APIView):
    """Admin-only direct MPA lifecycle change; Staff keep using POST /approvals/."""

    permission_classes = [IsAdmin]
    target_status = None
    serializer_class = None

    def post(self, request, mpa_id):
        serializer = self.serializer_class(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = admin_set_mpa_lifecycle(
                mpa_id=mpa_id,
                target_status=self.target_status,
                actor=request.user,
                reason=serializer.validated_data.get("reason"),
            )
        except DomainValidationError as exc:
            _lifecycle_command_error(exc)
        instance = get_object_or_404(mpa_selectors.get_mpa(updated.mpa_id))
        context = {
            "request": request,
            "primary_ordinance_status_by_mpa": legal.primary_ordinance_status_for_mpas([instance.mpa_id]),
            "calculated_extent_by_mpa": calculate_current_extents([instance.mpa_id]),
        }
        return Response(MpaDetailSerializer(instance, context=context).data)


class MpaArchiveView(_MpaLifecycleView):
    target_status = "archived"
    serializer_class = LifecycleReasonRequiredSerializer


class MpaReactivationView(_MpaLifecycleView):
    target_status = "active"
    serializer_class = LifecycleReasonOptionalSerializer


class _ComponentLifecycleView(APIView):
    """Admin-only direct component lifecycle change, with the public-visibility acknowledgement."""

    permission_classes = [IsAdmin]
    target_status = None
    serializer_class = None

    def post(self, request, component_id):
        data, acknowledgement = _split_request_field(request.data, "public_visibility_acknowledgement")
        serializer = self.serializer_class(data=data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = admin_set_component_lifecycle(
                component_id=component_id,
                target_status=self.target_status,
                actor=request.user,
                reason=serializer.validated_data.get("reason"),
                acknowledgement=acknowledgement,
            )
        except ApprovalWorkflowError as exc:
            _safeguard_error(exc)
        except DomainValidationError as exc:
            _lifecycle_command_error(exc)
        instance = get_object_or_404(spatial_selectors.get_component(updated.spatial_component_id))
        return Response(ComponentDetailSerializer(instance).data)


class ComponentRetirementView(_ComponentLifecycleView):
    target_status = "retired"
    serializer_class = LifecycleReasonRequiredSerializer


class ComponentReactivationView(_ComponentLifecycleView):
    target_status = "active"
    serializer_class = LifecycleReasonOptionalSerializer


class OrdinanceRetirementView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, ordinance_id):
        serializer = OrdinanceRetirementSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = retire_ordinance(
                ordinance_id=ordinance_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except DomainValidationError as exc:
            _ordinance_command_error(exc)
        if updated is None:
            raise Http404
        return Response({"ordinance_id": updated.ordinance_id, "lifecycle_status": updated.lifecycle_status})


class OrdinanceReactivationView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, ordinance_id):
        if request.data:
            raise ValidationError({"unknown_fields": sorted(request.data.keys())})
        updated = reactivate_ordinance(ordinance_id=ordinance_id, actor=request.user)
        if updated is None:
            raise Http404
        return Response({"ordinance_id": updated.ordinance_id, "lifecycle_status": updated.lifecycle_status})
