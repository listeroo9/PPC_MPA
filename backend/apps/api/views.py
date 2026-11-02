from django.db.models import Q
from django.conf import settings
from django.http import Http404
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.domain.models import (
    MpaSpatialComponent,
    Ordinance,
    OrdinanceMpa,
)
from apps.domain.models.enums import (
    MpaStatus,
    OrdinanceLegalStatus,
    OrdinanceLifecycleStatus,
    SpatialComponentStatus,
)
from apps.domain.selectors import legal
from apps.domain.selectors import ecosystems as ecosystem_selectors
from apps.domain.selectors import mpas as mpa_selectors
from apps.domain.selectors import ordinances as ordinance_selectors
from apps.domain.selectors import spatial as spatial_selectors
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.mpas import (
    ArchivedMpaMetadataConflict,
    create_mpa,
    update_mpa,
)
from apps.domain.services.errors import LifecycleValidationError
from apps.domain.services.spatial_components import (
    ComponentMetadataConflict,
    create_spatial_component,
    update_spatial_component,
)
from apps.domain.services.boundary_versions import (
    BoundaryVersionConflict,
    create_boundary_draft,
    update_boundary_draft,
)
from apps.domain.services.ecosystems import (
    EcosystemRecordConflict,
    create_ecosystem_record,
    update_ecosystem_record,
)
from apps.domain.services.ordinance_commands import (
    OrdinanceCommandConflict,
    associate_ordinance_with_mpa,
    create_ordinance,
    create_ordinance_relationship,
    create_ordinance_rule,
    create_ordinance_section,
    list_ordinance_sections,
    reactivate_ordinance,
    retire_ordinance,
    update_ordinance,
    update_ordinance_mpa_association,
    update_ordinance_relationship,
    update_ordinance_rule,
    update_ordinance_section,
)
from apps.identity.permissions import IsAdmin, IsAdminOrStaff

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
    SpatialComponentCreateSerializer,
    SpatialComponentUpdateSerializer,
    EcosystemRecordCreateSerializer,
    EcosystemRecordListFilters,
    EcosystemRecordReadSerializer,
    EcosystemRecordUpdateSerializer,
    OrdinanceDetailSerializer,
    OrdinanceListSerializer,
    OrdinanceRelationshipSerializer,
    OrdinanceRuleSerializer,
    OrdinanceWriteSerializer,
    OrdinanceUpdateSerializer,
    OrdinanceAssociationWriteSerializer,
    OrdinanceAssociationUpdateSerializer,
    OrdinanceSectionReadSerializer,
    OrdinanceSectionWriteSerializer,
    OrdinanceSectionUpdateSerializer,
    OrdinanceRuleWriteSerializer,
    OrdinanceRuleUpdateSerializer,
    OrdinanceRelationshipWriteSerializer,
    OrdinanceRelationshipUpdateSerializer,
    OrdinanceRetirementSerializer,
    OrdinanceMpaLinkSerializer,
)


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
    legal_status = serializers.ChoiceField(
        required=False, choices=OrdinanceLegalStatus.choices
    )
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
        return self.respond_with_page(request, queryset, MpaListSerializer)

    def post(self, request):
        serializer = MpaCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = create_mpa(actor=request.user, **serializer.validated_data)
        except DomainValidationError as exc:
            _mpa_command_validation_error(exc)
        instance = get_object_or_404(mpa_selectors.get_mpa(created.mpa_id))
        return Response(MpaDetailSerializer(instance).data, status=201)


class MpaDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get_permissions(self):
        if self.request.method == "PATCH":
            return [IsAdmin()]
        return super().get_permissions()

    def get(self, request, mpa_id):
        instance = get_object_or_404(mpa_selectors.get_mpa(mpa_id))
        return Response(MpaDetailSerializer(instance).data)

    def patch(self, request, mpa_id):
        serializer = MpaUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_mpa(
                mpa_id=mpa_id,
                actor=request.user,
                **serializer.validated_data,
            )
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
        return Response(MpaDetailSerializer(instance).data)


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
        serializer = SpatialComponentCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = create_spatial_component(
                mpa_id=mpa_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except ComponentMetadataConflict as exc:
            error = APIException({
                "code": "component_metadata_conflict",
                "detail": str(exc),
            })
            error.status_code = 409
            raise error from exc
        except LifecycleValidationError as exc:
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
        serializer = SpatialComponentUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_spatial_component(
                component_id=component_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except ComponentMetadataConflict as exc:
            error = APIException({
                "code": "component_metadata_conflict",
                "detail": str(exc),
            })
            error.status_code = 409
            raise error from exc
        except LifecycleValidationError as exc:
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
        serializer = OrdinanceWriteSerializer(data=request.data)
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
        return self.respond_with_page(request, queryset, OrdinanceListSerializer)


class OrdinanceDetailView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get_permissions(self):
        if self.request.method == "PATCH":
            return [IsAdmin()]
        return super().get_permissions()

    def patch(self, request, ordinance_id):
        serializer = OrdinanceUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_ordinance(
                ordinance_id=ordinance_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if updated is None:
            raise Http404
        instance = get_object_or_404(
            ordinance_selectors.get_ordinance(updated.ordinance_id)
        )
        linked_mpa_ids = [link.mpa_id for link in instance.api_mpa_links]
        resolution = legal.legal_resolutions_for_mpas(linked_mpa_ids)
        return Response(OrdinanceDetailSerializer(
            instance,
            context={"legal_resolution": resolution},
        ).data)

    def get(self, request, ordinance_id):
        instance = get_object_or_404(
            ordinance_selectors.get_ordinance(ordinance_id)
        )
        linked_mpa_ids = [link.mpa_id for link in instance.api_mpa_links]
        resolution = legal.legal_resolutions_for_mpas(linked_mpa_ids)
        return Response(
            OrdinanceDetailSerializer(
                instance,
                context={"legal_resolution": resolution},
            ).data
        )


class OrdinanceRelationshipListView(PaginatedOperationalListView):
    def get_permissions(self):
        if self.request.method == "POST":
            return [IsAdmin()]
        return super().get_permissions()

    def post(self, request, ordinance_id):
        serializer = OrdinanceRelationshipWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = create_ordinance_relationship(
                ordinance_id=ordinance_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if created is None:
            raise Http404
        return Response(
            OrdinanceRelationshipSerializer(
                created,
                context={"ordinance_id": ordinance_id},
            ).data,
            status=201,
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
        serializer = OrdinanceRuleWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = create_ordinance_rule(
                ordinance_id=ordinance_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if created is None:
            raise Http404
        return Response(OrdinanceRuleSerializer(created).data, status=201)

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
        serializer = OrdinanceAssociationWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = associate_ordinance_with_mpa(
                ordinance_id=ordinance_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if created is None:
            raise Http404
        return Response(OrdinanceMpaLinkSerializer(created).data, status=201)


class OrdinanceMpaAssociationDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, ordinance_id, mpa_id):
        serializer = OrdinanceAssociationUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_ordinance_mpa_association(
                ordinance_id=ordinance_id,
                mpa_id=mpa_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if updated is None:
            raise Http404
        return Response(OrdinanceMpaLinkSerializer(updated).data)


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
        serializer = OrdinanceSectionWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = create_ordinance_section(
                ordinance_id=ordinance_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if created is None:
            raise Http404
        return Response(OrdinanceSectionReadSerializer(created).data, status=201)


class OrdinanceSectionDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, ordinance_id, section_id):
        serializer = OrdinanceSectionUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_ordinance_section(
                ordinance_id=ordinance_id,
                section_id=section_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if updated is None:
            raise Http404
        return Response(OrdinanceSectionReadSerializer(updated).data)


class OrdinanceRuleDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, ordinance_id, rule_id):
        serializer = OrdinanceRuleUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_ordinance_rule(
                ordinance_id=ordinance_id,
                rule_id=rule_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if updated is None:
            raise Http404
        return Response(OrdinanceRuleSerializer(updated).data)


class OrdinanceRelationshipDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, relationship_id):
        serializer = OrdinanceRelationshipUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = update_ordinance_relationship(
                relationship_id=relationship_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (OrdinanceCommandConflict, DomainValidationError) as exc:
            _ordinance_command_error(exc)
        if updated is None:
            raise Http404
        return Response(OrdinanceRelationshipSerializer(
            updated,
            context={"ordinance_id": str(updated.source_ordinance_id)},
        ).data)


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
