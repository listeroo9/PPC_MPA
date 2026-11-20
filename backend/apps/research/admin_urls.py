from django.urls import path

from .grant_views import AdminGrantItemRevokeView, AdminResearchTargetSearchView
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
    # Phase 2C-D: target search for request review, and per-dataset grant revocation.
    path("research-targets/", AdminResearchTargetSearchView.as_view(), name="admin-research-target-search"),
    path(
        "research-grants/<uuid:grant_id>/items/<uuid:item_id>/revoke/",
        AdminGrantItemRevokeView.as_view(),
        name="admin-research-grant-item-revoke",
    ),
]
