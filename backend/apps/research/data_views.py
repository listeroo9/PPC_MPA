"""Researcher-facing read-only data endpoints (Phase R3).

Scope mapping (one scope per endpoint; the access log records one scope):
  mpas:read     -> MPA metadata list/detail
  spatial:read  -> boundary JSON, boundary.geojson, mpas.geojson
  ordinances:read -> ordinance list/detail (recorded legal evidence; R5A)
  effectiveness:read -> reviewed MEAT assessment list/detail (R6A)
  ecosystems:read -> verified ecosystem record list/detail (R7B)
  incident-stats:read -> anonymous aggregated incident statistics per MPA/year (R8A)
Spatial features carry only identifying MPA properties (id, name, type).
"""

from django.utils.cache import patch_vary_headers
from rest_framework.exceptions import NotFound
from rest_framework.renderers import JSONRenderer
from rest_framework.response import Response

from .data_serializers import ResearchMpaSerializer
from .ecosystem_selectors import (
    build_ecosystem_records,
    eligible_ecosystem_records,
    get_eligible_ecosystem_record,
)
from .ecosystem_serializers import ResearchEcosystemSerializer
from .effectiveness_selectors import (
    build_effectiveness_records,
    eligible_effectiveness_assessments,
    get_eligible_effectiveness_assessment,
)
from .effectiveness_serializers import ResearchEffectivenessAssessmentSerializer
from .ordinance_selectors import build_ordinance_records, eligible_ordinances, get_eligible_ordinance
from .ordinance_serializers import ResearchOrdinanceSerializer
from .incident_stats_selectors import build_incident_statistics, incident_statistics_rows
from .incident_stats_serializers import ResearchIncidentStatisticsSerializer
from .pagination import ResearchPageNumberPagination
from .renderers import GeoJSONRenderer
from .scopes import (
    ECOSYSTEMS_READ,
    EFFECTIVENESS_READ,
    INCIDENT_STATS_READ,
    MPAS_READ,
    ORDINANCES_READ,
    SPATIAL_READ,
)
from .selectors import (
    attach_boundary_summaries,
    build_mpa_boundaries,
    count_geojson_features,
    eligible_mpas,
    geojson_features,
    get_eligible_mpa,
)
from .views import ResearchAPIView


class _ResearchDataView(ResearchAPIView):
    """Applies one cache policy to EVERY dataset response (success and error):
    responses are credential-specific and must not be stored by shared caches."""

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "private, no-store"
        patch_vary_headers(response, ("Authorization",))
        return response


class _GeoJSONMixin:
    # */* and application/geo+json -> GeoJSON; application/json still works.
    renderer_classes = [GeoJSONRenderer, JSONRenderer]


def _require_mpa(mpa_id):
    mpa = get_eligible_mpa(mpa_id)
    if mpa is None:
        raise NotFound("Not found.")
    return mpa


class ResearchMpaListView(_ResearchDataView):
    required_research_scope = MPAS_READ

    def get(self, request):
        paginator = ResearchPageNumberPagination()
        page = paginator.paginate_queryset(eligible_mpas(), request, view=self)
        self.research_result_count = len(page)
        attach_boundary_summaries(page)
        return paginator.get_paginated_response(ResearchMpaSerializer(page, many=True).data)


class ResearchMpaDetailView(_ResearchDataView):
    required_research_scope = MPAS_READ

    def get(self, request, mpa_id):
        mpa = _require_mpa(mpa_id)
        self.research_result_count = 1
        attach_boundary_summaries([mpa])
        return Response(ResearchMpaSerializer(mpa).data)


class ResearchMpaBoundaryView(_ResearchDataView):
    required_research_scope = SPATIAL_READ

    def get(self, request, mpa_id):
        mpa = _require_mpa(mpa_id)
        (boundary,) = build_mpa_boundaries([mpa])
        self.research_result_count = len(boundary["components"])
        return Response(boundary)


class ResearchMpaBoundaryGeoJSONView(_GeoJSONMixin, _ResearchDataView):
    required_research_scope = SPATIAL_READ

    def get(self, request, mpa_id):
        mpa = _require_mpa(mpa_id)
        (boundary,) = build_mpa_boundaries([mpa])
        features = geojson_features(boundary)
        self.research_result_count = len(features)
        return Response(
            {
                "type": "FeatureCollection",
                "features": features,
                "numberMatched": len(features),
                "numberReturned": len(features),
            }
        )


class ResearchMpaCollectionGeoJSONView(_GeoJSONMixin, _ResearchDataView):
    """Component features of all eligible MPAs, paginated BY MPA (never by
    feature) so one MPA's hierarchy is never split across pages.

    RFC 7946 foreign members: numberMatched (total features across all pages),
    numberReturned (features on this page), next, previous. The links carry
    only page/page_size.
    """

    required_research_scope = SPATIAL_READ

    def get(self, request):
        paginator = ResearchPageNumberPagination()
        page = paginator.paginate_queryset(eligible_mpas(), request, view=self)
        features = []
        for boundary in build_mpa_boundaries(page):
            features.extend(geojson_features(boundary))
        self.research_result_count = len(features)
        return Response(
            {
                "type": "FeatureCollection",
                "features": features,
                "numberMatched": count_geojson_features(),
                "numberReturned": len(features),
                "next": paginator.get_next_link(),
                "previous": paginator.get_previous_link(),
            }
        )


class ResearchOrdinanceListView(_ResearchDataView):
    """Paginated FULL ordinance records (same shape as the detail view), so one paginated
    walk is a complete export. No filters in R5A: the pagination links keep only
    page/page_size."""

    required_research_scope = ORDINANCES_READ

    def get(self, request):
        paginator = ResearchPageNumberPagination()
        page = paginator.paginate_queryset(eligible_ordinances(), request, view=self)
        self.research_result_count = len(page)
        data = ResearchOrdinanceSerializer(build_ordinance_records(page), many=True).data
        return paginator.get_paginated_response(data)


class ResearchOrdinanceDetailView(_ResearchDataView):
    required_research_scope = ORDINANCES_READ

    def get(self, request, ordinance_id):
        ordinance = get_eligible_ordinance(ordinance_id)
        if ordinance is None:
            raise NotFound("Not found.")
        self.research_result_count = 1
        (record,) = build_ordinance_records([ordinance])
        return Response(ResearchOrdinanceSerializer(record).data)


class ResearchEffectivenessListView(_ResearchDataView):
    """Paginated FULL records of reviewed MEAT assessments that pass the publication-integrity rule
    (see effectiveness_selectors). All reviewed assessments are listed (history); no filters."""

    required_research_scope = EFFECTIVENESS_READ

    def get(self, request):
        paginator = ResearchPageNumberPagination()
        page = paginator.paginate_queryset(eligible_effectiveness_assessments(), request, view=self)
        records = build_effectiveness_records(page)
        self.research_result_count = len(records)
        return paginator.get_paginated_response(ResearchEffectivenessAssessmentSerializer(records, many=True).data)


class ResearchEffectivenessDetailView(_ResearchDataView):
    required_research_scope = EFFECTIVENESS_READ

    def get(self, request, assessment_id):
        assessment = get_eligible_effectiveness_assessment(assessment_id)
        records = build_effectiveness_records([assessment]) if assessment is not None else []
        if not records:
            raise NotFound("Not found.")
        self.research_result_count = 1
        return Response(ResearchEffectivenessAssessmentSerializer(records[0]).data)


class ResearchEcosystemListView(_ResearchDataView):
    """Paginated FULL records of verified ecosystem records (Phase R7A release rule). All verified
    baseline and monitoring records are listed (history); no filters."""

    required_research_scope = ECOSYSTEMS_READ

    def get(self, request):
        paginator = ResearchPageNumberPagination()
        page = paginator.paginate_queryset(eligible_ecosystem_records(), request, view=self)
        self.research_result_count = len(page)
        return paginator.get_paginated_response(
            ResearchEcosystemSerializer(build_ecosystem_records(page), many=True).data
        )


class ResearchEcosystemDetailView(_ResearchDataView):
    required_research_scope = ECOSYSTEMS_READ

    def get(self, request, record_id):
        record = get_eligible_ecosystem_record(record_id)
        if record is None:
            raise NotFound("Not found.")
        self.research_result_count = 1
        (data,) = build_ecosystem_records([record])
        return Response(ResearchEcosystemSerializer(data).data)


class ResearchIncidentStatisticsListView(_ResearchDataView):
    """Paginated anonymous incident statistics, one row per (MPA, reporting year) (R8A). Aggregates only:
    no raw incidents, no detail route, no filters (the pagination links keep only page/page_size)."""

    required_research_scope = INCIDENT_STATS_READ

    def get(self, request):
        paginator = ResearchPageNumberPagination()
        page = paginator.paginate_queryset(incident_statistics_rows(), request, view=self)
        records = build_incident_statistics(page)
        self.research_result_count = len(records)
        return paginator.get_paginated_response(ResearchIncidentStatisticsSerializer(records, many=True).data)
