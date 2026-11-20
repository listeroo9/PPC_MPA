from django.urls import path

from .access_views import ResearchAccessSummaryView
from .data_views import (
    ResearchEcosystemDetailView,
    ResearchEcosystemListView,
    ResearchEffectivenessDetailView,
    ResearchEffectivenessListView,
    ResearchIncidentStatisticsListView,
    ResearchMpaBoundaryGeoJSONView,
    ResearchMpaBoundaryView,
    ResearchMpaCollectionGeoJSONView,
    ResearchMpaDetailView,
    ResearchMpaListView,
    ResearchOrdinanceDetailView,
    ResearchOrdinanceListView,
)

# Mounted at /api/v1/research/ — read-only, research-credential authenticated.
urlpatterns = [
    # The caller's own effective access (datasets, target modes, granted targets, limits).
    path("access/", ResearchAccessSummaryView.as_view(), name="research-access-summary"),
    path("mpas/", ResearchMpaListView.as_view(), name="research-mpa-list"),
    path("mpas.geojson", ResearchMpaCollectionGeoJSONView.as_view(), name="research-mpa-geojson"),
    path("mpas/<uuid:mpa_id>/", ResearchMpaDetailView.as_view(), name="research-mpa-detail"),
    path("mpas/<uuid:mpa_id>/boundary/", ResearchMpaBoundaryView.as_view(), name="research-mpa-boundary"),
    path(
        "mpas/<uuid:mpa_id>/boundary.geojson",
        ResearchMpaBoundaryGeoJSONView.as_view(),
        name="research-mpa-boundary-geojson",
    ),
    path("ordinances/", ResearchOrdinanceListView.as_view(), name="research-ordinance-list"),
    path(
        "ordinances/<uuid:ordinance_id>/",
        ResearchOrdinanceDetailView.as_view(),
        name="research-ordinance-detail",
    ),
    path(
        "effectiveness-assessments/",
        ResearchEffectivenessListView.as_view(),
        name="research-effectiveness-list",
    ),
    path(
        "effectiveness-assessments/<uuid:assessment_id>/",
        ResearchEffectivenessDetailView.as_view(),
        name="research-effectiveness-detail",
    ),
    path("ecosystems/", ResearchEcosystemListView.as_view(), name="research-ecosystem-list"),
    path(
        "ecosystems/<uuid:record_id>/",
        ResearchEcosystemDetailView.as_view(),
        name="research-ecosystem-detail",
    ),
    path(
        "incident-statistics/",
        ResearchIncidentStatisticsListView.as_view(),
        name="research-incident-statistics-list",
    ),
]
