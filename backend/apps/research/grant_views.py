"""Phase 2C-D HTTP endpoints for target discovery and grant management.

  GET  /api/v1/public/research-access/catalog/                         public, per-IP throttled
  GET  /api/v1/admin/research-targets/                                  Admin only
  POST /api/v1/admin/research-grants/<grant_id>/items/<item_id>/revoke/ Admin only

The public catalog only re-publishes identities the public site already discloses
(public-map MPAs) plus, ONLY when an Admin enabled it, ordinance number + title. It
returns no counts, links, statuses, contents or notes, and fails closed (404) when the
catalog or a dataset's listing is disabled. The Admin search is a different set
(research eligibility) and is never reachable anonymously.
"""

import uuid

from django.db.models import Q
from rest_framework import status
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.pagination import OperationalPageNumberPagination
from apps.core.throttles import CacheFailureSafeScopedRateThrottle
from apps.domain.models import OrdinanceMpa
from apps.identity.permissions import IsAdmin

from .access_scope import TARGET_KIND_MPA, target_kind_for_scope
from .admin_views import _no_store, _raise_service_error
from .pagination import ResearchPageNumberPagination
from .scopes import ALLOWED_RESEARCH_SCOPES
from .services import (
    ResearchClientPermissionError,
    ResearchClientStateError,
    ResearchClientValidationError,
    revoke_grant_item,
)
from .targets import SEARCH_MAX_LENGTH, catalog_rows, catalog_settings, eligible_mpas_for, eligible_ordinances, listing_enabled

CATALOG_UNAVAILABLE = "The research target catalog is not available."


def _dataset(request, *, required):
    value = request.query_params.get("dataset")
    if value is None and not required:
        return None
    if value not in ALLOWED_RESEARCH_SCOPES:
        raise ValidationError({"dataset": ["Give a supported dataset."]})
    return value


def _search(request):
    value = (request.query_params.get("search") or "").strip()
    if len(value) > SEARCH_MAX_LENGTH:
        raise ValidationError({"search": [f"Use at most {SEARCH_MAX_LENGTH} characters."]})
    return value


class ResearchCatalogView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "research_catalog"
    http_method_names = ["get", "head", "options"]

    def get(self, request):
        flags = catalog_settings()
        if not flags["enabled"]:
            raise NotFound(CATALOG_UNAVAILABLE)
        dataset = _dataset(request, required=False)
        if dataset is None:
            # Dataset definitions: what can be selected directly, and what must be described.
            return Response(
                {
                    "datasets": [
                        {
                            "scope": scope,
                            "target_kind": target_kind_for_scope(scope),
                            "direct_selection": listing_enabled(scope, flags),
                            "target_modes": ["selected", "assisted", "all"]
                            if listing_enabled(scope, flags)
                            else ["assisted", "all"],
                        }
                        for scope in sorted(ALLOWED_RESEARCH_SCOPES)
                    ]
                }
            )
        rows = catalog_rows(dataset, search=_search(request), flags=flags)
        if rows is None:
            raise NotFound(CATALOG_UNAVAILABLE)
        extra = {"dataset": dataset}
        if request.query_params.get("search"):
            extra["search"] = _search(request)
        paginator = ResearchPageNumberPagination(extra_query=extra)
        page = paginator.paginate_queryset(rows, request, view=self)
        # No total count: the catalog is for picking, not for measuring anything.
        return Response(
            {
                "dataset": dataset,
                "target_kind": target_kind_for_scope(dataset),
                "results": page,
                "next": paginator.get_next_link(),
                "previous": paginator.get_previous_link(),
            }
        )

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        # Reflects Admin disclosure switches: never cached by shared caches for long.
        response["Cache-Control"] = "no-store"
        return response


class AdminResearchTargetSearchView(APIView):
    """Admin-only target search for reviewing requests (research eligibility, not the
    public catalog): ?dataset=<scope>&search=&linked_mpa=<uuid> (ordinances only)."""

    permission_classes = [IsAdmin]

    def get(self, request):
        dataset = _dataset(request, required=True)
        search = _search(request)
        kind = target_kind_for_scope(dataset)
        linked = request.query_params.get("linked_mpa")
        if linked is not None:
            if kind == TARGET_KIND_MPA:
                raise ValidationError({"linked_mpa": ["Only ordinance datasets can be filtered by linked MPA."]})
            try:
                linked = uuid.UUID(linked)
            except ValueError:
                raise ValidationError({"linked_mpa": ["Must be a valid UUID."]}) from None
        paginator = OperationalPageNumberPagination()
        if kind == TARGET_KIND_MPA:
            queryset = eligible_mpas_for(dataset)
            if search:
                queryset = queryset.filter(Q(name__icontains=search) | Q(barangay__icontains=search))
            page = paginator.paginate_queryset(
                queryset.order_by("name", "mpa_id").values("mpa_id", "name", "mpa_type", "barangay", "status", "archived_at"),
                request,
                view=self,
            )
            results = [
                {
                    "id": str(row["mpa_id"]), "name": row["name"], "mpa_type": row["mpa_type"],
                    "barangay": row["barangay"], "status": row["status"], "archived": row["archived_at"] is not None,
                }
                for row in page
            ]
        else:
            queryset = eligible_ordinances()
            if search:
                queryset = queryset.filter(Q(ordinance_number__icontains=search) | Q(title__icontains=search))
            if linked is not None:
                queryset = queryset.filter(ordinance_id__in=OrdinanceMpa.objects.filter(mpa_id=linked).values("ordinance_id"))
            page = paginator.paginate_queryset(
                queryset.order_by("ordinance_number", "ordinance_id").values("ordinance_id", "ordinance_number", "title"),
                request,
                view=self,
            )
            links = {}
            for link in OrdinanceMpa.objects.filter(ordinance_id__in=[row["ordinance_id"] for row in page]).values(
                "ordinance_id", "mpa_id"
            ):
                links.setdefault(link["ordinance_id"], []).append(str(link["mpa_id"]))
            results = [
                {
                    "id": str(row["ordinance_id"]), "ordinance_number": row["ordinance_number"], "title": row["title"],
                    "linked_mpa_ids": sorted(links.get(row["ordinance_id"], [])),
                }
                for row in page
            ]
        response = paginator.get_paginated_response(results)
        response.data["dataset"] = dataset
        return _no_store(response)


class AdminGrantItemRevokeView(APIView):
    permission_classes = [IsAdmin]

    def post(self, request, grant_id, item_id):
        data = request.data if isinstance(request.data, dict) else {}
        if set(data) - {"reason"}:
            raise ValidationError({"detail": "Only a reason is accepted."})
        try:
            item = revoke_grant_item(actor=request.user, grant_id=grant_id, grant_item_id=item_id, reason=data.get("reason"))
        except (ResearchClientPermissionError, ResearchClientValidationError, ResearchClientStateError) as error:
            _raise_service_error(error)
        if item is None:
            raise NotFound("Not found.")
        return _no_store(
            Response(
                {
                    "id": str(item.grant_item_id),
                    "grant_id": str(item.grant_id),
                    "scope": item.scope,
                    "revoked_at": item.revoked_at.isoformat(),
                    "revocation_reason": item.revocation_reason,
                },
                status=status.HTTP_200_OK,
            )
        )
