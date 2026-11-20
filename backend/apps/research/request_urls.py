from django.urls import path

from .grant_views import ResearchCatalogView
from .request_views import (
    ResearchAccessRequestApproveView,
    ResearchAccessRequestDetailView,
    ResearchAccessRequestListView,
    ResearchAccessRequestReissueClaimView,
    ResearchAccessRequestRejectView,
    ResearchAccessRequestSubmitView,
    ResearchClaimDeclineView,
    ResearchClaimPreviewView,
    ResearchClaimRedeemView,
    ResearchRequestStatusView,
)

# Mounted at /api/v1/public/research-access/ (anonymous, throttled).
public_urlpatterns = [
    path("requests/", ResearchAccessRequestSubmitView.as_view(), name="research-access-request-submit"),
    path("requests/status/", ResearchRequestStatusView.as_view(), name="research-access-request-status"),
    path("catalog/", ResearchCatalogView.as_view(), name="research-access-catalog"),
    path("claims/preview/", ResearchClaimPreviewView.as_view(), name="research-claim-preview"),
    path("claims/redeem/", ResearchClaimRedeemView.as_view(), name="research-claim-redeem"),
    path("claims/decline/", ResearchClaimDeclineView.as_view(), name="research-claim-decline"),
]

# Mounted at /api/v1/admin/research-access-requests/ (Admin only).
admin_urlpatterns = [
    path("", ResearchAccessRequestListView.as_view(), name="admin-research-request-list"),
    path("<uuid:request_id>/", ResearchAccessRequestDetailView.as_view(), name="admin-research-request-detail"),
    path("<uuid:request_id>/approve/", ResearchAccessRequestApproveView.as_view(), name="admin-research-request-approve"),
    path("<uuid:request_id>/reject/", ResearchAccessRequestRejectView.as_view(), name="admin-research-request-reject"),
    path(
        "<uuid:request_id>/reissue-claim/",
        ResearchAccessRequestReissueClaimView.as_view(),
        name="admin-research-request-reissue-claim",
    ),
]
