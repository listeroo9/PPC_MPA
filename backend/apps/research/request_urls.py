from django.urls import path

from .request_views import (
    ResearchAccessRequestApproveView,
    ResearchAccessRequestDetailView,
    ResearchAccessRequestListView,
    ResearchAccessRequestReissueClaimView,
    ResearchAccessRequestRejectView,
    ResearchAccessRequestSubmitView,
    ResearchClaimRedeemView,
)

# Mounted at /api/v1/public/research-access/ (anonymous, throttled).
public_urlpatterns = [
    path("requests/", ResearchAccessRequestSubmitView.as_view(), name="research-access-request-submit"),
    path("claims/redeem/", ResearchClaimRedeemView.as_view(), name="research-claim-redeem"),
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
