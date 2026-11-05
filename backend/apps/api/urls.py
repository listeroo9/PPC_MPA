from django.urls import path

from .views import (
    BoundaryDetailView,
    BoundaryHistoryView,
    ComponentDetailView,
    CurrentOperationalBoundaryView,
    EcosystemRecordCreateView,
    EcosystemRecordDetailView,
    EcosystemRecordListView,
    MpaComponentListView,
    MpaDetailView,
    MpaListView,
    OrdinanceCorrectionView,
    OrdinanceDetailView,
    OrdinanceListView,
    OrdinanceAmendmentView,
    OrdinanceReplacementView,
    OrdinanceRepealView,
    OrdinanceMpaAssociationDetailView,
    OrdinanceMpaAssociationListView,
    OrdinanceReactivationView,
    OrdinanceRelationshipDetailView,
    OrdinanceRelationshipListView,
    OrdinanceRetirementView,
    OrdinanceRuleDetailView,
    OrdinanceRuleListView,
    OrdinanceSectionDetailView,
    OrdinanceSectionListView,
)
from .approval_views import (
    ApprovalDecisionView,
    ApprovalDetailView,
    ApprovalListCreateView,
    ApprovalRejectionView,
    BoundaryDraftSubmissionView,
)
from .meat_views import (
    MeatAssessmentDetailView,
    MeatAssessmentListCreateView,
    MeatAssessmentResponsesView,
    MeatAssessmentReturnView,
    MeatAssessmentReviewView,
    MeatAssessmentSubmitView,
    MeatItemListView,
    PublicLatestMeatAssessmentListView,
    PublicLatestMeatAssessmentView,
)
from .incident_views import (
    FieldIncidentApproveView,
    FieldIncidentDetailView,
    FieldIncidentListCreateView,
    FieldIncidentReturnView,
    FieldIncidentStatusView,
    FieldIncidentSubmitView,
    PublicFieldIncidentListView,
    PublicMpaFieldIncidentListView,
)
from .notification_views import (
    NotificationListView,
    NotificationReadAllView,
    NotificationReadView,
    NotificationUnreadCountView,
)
from .system_settings import PublicSystemSettingsView, SystemSettingsView
from .audit_views import AuditLogListView
from .public_mpa_views import PublicMpaListView

urlpatterns = [
    path("audit-logs/", AuditLogListView.as_view(), name="audit-log-list"),
    path("system-settings/public/", PublicSystemSettingsView.as_view(), name="public-system-settings"),
    path("system-settings/", SystemSettingsView.as_view(), name="system-settings"),
    path("public/mpas/", PublicMpaListView.as_view(), name="public-mpa-list"),
    path("notifications/", NotificationListView.as_view(), name="notification-list"),
    path(
        "notifications/unread-count/",
        NotificationUnreadCountView.as_view(),
        name="notification-unread-count",
    ),
    path(
        "notifications/read-all/",
        NotificationReadAllView.as_view(),
        name="notification-read-all",
    ),
    path(
        "notifications/<uuid:notification_id>/read/",
        NotificationReadView.as_view(),
        name="notification-read",
    ),
    path("incidents/", FieldIncidentListCreateView.as_view(), name="field-incident-list-create"),
    path("incidents/<uuid:incident_id>/", FieldIncidentDetailView.as_view(), name="field-incident-detail"),
    path("incidents/<uuid:incident_id>/submit/", FieldIncidentSubmitView.as_view(), name="field-incident-submit"),
    path("incidents/<uuid:incident_id>/approve/", FieldIncidentApproveView.as_view(), name="field-incident-approve"),
    path("incidents/<uuid:incident_id>/return/", FieldIncidentReturnView.as_view(), name="field-incident-return"),
    path("incidents/<uuid:incident_id>/status/", FieldIncidentStatusView.as_view(), name="field-incident-status"),
    path("public/incidents/", PublicFieldIncidentListView.as_view(), name="public-field-incidents"),
    path("public/mpas/<uuid:mpa_id>/incidents/", PublicMpaFieldIncidentListView.as_view(), name="public-mpa-field-incidents"),
    path("meat-items/", MeatItemListView.as_view(), name="meat-item-list"),
    path(
        "meat-assessments/",
        MeatAssessmentListCreateView.as_view(),
        name="meat-assessment-list-create",
    ),
    path(
        "meat-assessments/<uuid:assessment_id>/",
        MeatAssessmentDetailView.as_view(),
        name="meat-assessment-detail",
    ),
    path(
        "meat-assessments/<uuid:assessment_id>/responses/",
        MeatAssessmentResponsesView.as_view(),
        name="meat-assessment-responses",
    ),
    path(
        "meat-assessments/<uuid:assessment_id>/submit/",
        MeatAssessmentSubmitView.as_view(),
        name="meat-assessment-submit",
    ),
    path(
        "meat-assessments/<uuid:assessment_id>/return/",
        MeatAssessmentReturnView.as_view(),
        name="meat-assessment-return",
    ),
    path(
        "meat-assessments/<uuid:assessment_id>/review/",
        MeatAssessmentReviewView.as_view(),
        name="meat-assessment-review",
    ),
    path(
        "public/meat-effectiveness/",
        PublicLatestMeatAssessmentListView.as_view(),
        name="public-latest-meat-assessments",
    ),
    path(
        "public/mpas/<uuid:mpa_id>/meat-effectiveness/",
        PublicLatestMeatAssessmentView.as_view(),
        name="public-latest-meat-assessment",
    ),
    path("approvals/", ApprovalListCreateView.as_view(), name="approval-list-create"),
    path(
        "approvals/<uuid:request_id>/",
        ApprovalDetailView.as_view(),
        name="approval-detail",
    ),
    path(
        "approvals/<uuid:request_id>/approve/",
        ApprovalDecisionView.as_view(),
        name="approval-approve",
    ),
    path(
        "approvals/<uuid:request_id>/reject/",
        ApprovalRejectionView.as_view(),
        name="approval-reject",
    ),
    path("mpas/", MpaListView.as_view(), name="operational-mpa-list"),
    path("mpas/<uuid:mpa_id>/", MpaDetailView.as_view(), name="operational-mpa-detail"),
    path(
        "mpas/<uuid:mpa_id>/ecosystems/",
        EcosystemRecordCreateView.as_view(),
        name="operational-mpa-ecosystem-create",
    ),
    path(
        "ecosystems/",
        EcosystemRecordListView.as_view(),
        name="operational-ecosystem-list",
    ),
    path(
        "ecosystems/<uuid:record_id>/",
        EcosystemRecordDetailView.as_view(),
        name="operational-ecosystem-detail",
    ),
    path(
        "mpas/<uuid:mpa_id>/components/",
        MpaComponentListView.as_view(),
        name="operational-mpa-components",
    ),
    path(
        "components/<uuid:component_id>/",
        ComponentDetailView.as_view(),
        name="operational-component-detail",
    ),
    path(
        "components/<uuid:component_id>/boundaries/",
        BoundaryHistoryView.as_view(),
        name="operational-boundary-history",
    ),
    path(
        "components/<uuid:component_id>/current-boundary/",
        CurrentOperationalBoundaryView.as_view(),
        name="operational-current-boundary",
    ),
    path(
        "boundaries/<uuid:boundary_version_id>/",
        BoundaryDetailView.as_view(),
        name="operational-boundary-detail",
    ),
    path(
        "boundaries/<uuid:boundary_version_id>/submit/",
        BoundaryDraftSubmissionView.as_view(),
        name="operational-boundary-submit",
    ),
    path(
        "ordinances/",
        OrdinanceListView.as_view(),
        name="operational-ordinance-list",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/corrections/",
        OrdinanceCorrectionView.as_view(),
        name="operational-ordinance-correction",
    ),
    path(
        "ordinances/<uuid:target_ordinance_id>/amendments/",
        OrdinanceAmendmentView.as_view(),
        name="operational-ordinance-amendment",
    ),
    path(
        "ordinances/<uuid:target_ordinance_id>/replacements/",
        OrdinanceReplacementView.as_view(),
        name="operational-ordinance-replacement",
    ),
    path(
        "ordinances/<uuid:target_ordinance_id>/repeals/",
        OrdinanceRepealView.as_view(),
        name="operational-ordinance-repeal",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/",
        OrdinanceDetailView.as_view(),
        name="operational-ordinance-detail",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/mpas/",
        OrdinanceMpaAssociationListView.as_view(),
        name="operational-ordinance-mpa-list",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/mpas/<uuid:mpa_id>/",
        OrdinanceMpaAssociationDetailView.as_view(),
        name="operational-ordinance-mpa-detail",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/sections/",
        OrdinanceSectionListView.as_view(),
        name="operational-ordinance-section-list",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/sections/<uuid:section_id>/",
        OrdinanceSectionDetailView.as_view(),
        name="operational-ordinance-section-detail",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/rules/<uuid:rule_id>/",
        OrdinanceRuleDetailView.as_view(),
        name="operational-ordinance-rule-detail",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/relationships/",
        OrdinanceRelationshipListView.as_view(),
        name="operational-ordinance-relationships",
    ),
    path(
        "relationships/<uuid:relationship_id>/",
        OrdinanceRelationshipDetailView.as_view(),
        name="operational-ordinance-relationship-detail",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/rules/",
        OrdinanceRuleListView.as_view(),
        name="operational-ordinance-rules",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/retire/",
        OrdinanceRetirementView.as_view(),
        name="operational-ordinance-retire",
    ),
    path(
        "ordinances/<uuid:ordinance_id>/reactivate/",
        OrdinanceReactivationView.as_view(),
        name="operational-ordinance-reactivate",
    ),
]
