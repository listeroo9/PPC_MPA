from .authority import AuthorityRequest, ProtectedAuthorityHolder
from .effectiveness import EffectivenessAssessment, MeatAssessmentResponse, MeatItem
from .ecosystem import EcosystemRecord
from .icons import ActivityIcon
from .identity import Role, User
from .incidents import FieldIncident, FieldIncidentAnalysis
from .mpa import Mpa, MpaComponentBoundaryVersion, MpaGeometry, MpaSpatialComponent
from .ordinance import (
    Ordinance,
    OrdinanceDate,
    OrdinanceDeclaredArea,
    OrdinanceMapReference,
    OrdinanceMpa,
    OrdinanceRelationship,
    OrdinanceRule,
    OrdinanceSection,
    OrdinanceSpatialPoint,
    OrdinanceSpatialSource,
    SourceDocument,
)
from .research import (
    ResearchAccessGrant,
    ResearchAccessGrantItem,
    ResearchAccessGrantItemTarget,
    ResearchAccessRequest,
    ResearchAccessRequestItem,
    ResearchAccessRequestItemTarget,
    ResearchApiAccessLog,
    ResearchApiClaim,
    ResearchApiClient,
)
from .workflow import ApprovalRequest, AuditLog, Notification, SystemSetting

MAPPED_MODELS = (
    Role,
    User,
    Mpa,
    Ordinance,
    MpaGeometry,
    MpaSpatialComponent,
    OrdinanceMpa,
    SourceDocument,
    OrdinanceDate,
    OrdinanceSection,
    OrdinanceRule,
    OrdinanceRelationship,
    OrdinanceDeclaredArea,
    OrdinanceMapReference,
    OrdinanceSpatialSource,
    OrdinanceSpatialPoint,
    EffectivenessAssessment,
    MeatItem,
    MeatAssessmentResponse,
    EcosystemRecord,
    FieldIncident,
    FieldIncidentAnalysis,
    ApprovalRequest,
    Notification,
    AuditLog,
    SystemSetting,
    MpaComponentBoundaryVersion,
    ResearchApiClient,
    ResearchApiAccessLog,
    ResearchAccessRequest,
    ResearchApiClaim,
    ResearchAccessRequestItem,
    ResearchAccessRequestItemTarget,
    ResearchAccessGrant,
    ResearchAccessGrantItem,
    ResearchAccessGrantItemTarget,
    ProtectedAuthorityHolder,
    AuthorityRequest,
    ActivityIcon,
)

__all__ = [model.__name__ for model in MAPPED_MODELS] + ["MAPPED_MODELS"]
