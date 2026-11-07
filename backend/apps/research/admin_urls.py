from django.urls import path

from .admin_views import (
    ResearchClientAccessLogListView,
    ResearchClientDetailView,
    ResearchClientListCreateView,
    ResearchClientRevokeView,
    ResearchClientRotateView,
)

# Mounted at /api/v1/admin/ (Admin operational namespace, not /api/v1/research/).
urlpatterns = [
    path(
        "research-api-clients/",
        ResearchClientListCreateView.as_view(),
        name="admin-research-client-list-create",
    ),
    path(
        "research-api-clients/<uuid:client_id>/",
        ResearchClientDetailView.as_view(),
        name="admin-research-client-detail",
    ),
    path(
        "research-api-clients/<uuid:client_id>/revoke/",
        ResearchClientRevokeView.as_view(),
        name="admin-research-client-revoke",
    ),
    path(
        "research-api-clients/<uuid:client_id>/rotate/",
        ResearchClientRotateView.as_view(),
        name="admin-research-client-rotate",
    ),
    path(
        "research-api-clients/<uuid:client_id>/access-logs/",
        ResearchClientAccessLogListView.as_view(),
        name="admin-research-client-access-logs",
    ),
]
