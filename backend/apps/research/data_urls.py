from django.urls import path

from .data_views import (
    ResearchEffectivenessDetailView,
    ResearchEffectivenessListView,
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
]
