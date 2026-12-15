from django.db import models


class UserStatus(models.TextChoices):
    ACTIVE = "active", "Active"
    INACTIVE = "inactive", "Inactive"
    SUSPENDED = "suspended", "Suspended"


class MpaStatus(models.TextChoices):
    ACTIVE = "active", "Active"
    PENDING = "pending", "Pending"
    REVIEW = "review", "Review"
    ARCHIVED = "archived", "Archived"


class GeometryLifecycleStatus(models.TextChoices):
    CANDIDATE = "candidate", "Candidate"
    NEEDS_REVIEW = "needs_review", "Needs review"
    VERIFIED = "verified", "Verified"
    PUBLISHED = "published", "Published"
    REJECTED = "rejected", "Rejected"


class VerificationStatus(models.TextChoices):
    UNREVIEWED = "unreviewed", "Unreviewed"
    REVIEWED = "reviewed", "Reviewed"
    VERIFIED = "verified", "Verified"
    REJECTED = "rejected", "Rejected"
    UNRESOLVED = "unresolved", "Unresolved"


class BoundaryVersionStatus(models.TextChoices):
    DRAFT = "draft", "Draft"
    PENDING = "pending", "Pending"
    CURRENT = "current", "Current"
    HISTORICAL = "historical", "Historical"
    REJECTED = "rejected", "Rejected"


class SpatialComponentStatus(models.TextChoices):
    ACTIVE = "active", "Active"
    RETIRED = "retired", "Retired"


class OrdinanceLegalStatus(models.TextChoices):
    ACTIVE = "active", "Active"
    AMENDED = "amended", "Amended"
    REPLACED = "replaced", "Replaced"
    REPEALED = "repealed", "Repealed"


class OrdinanceLifecycleStatus(models.TextChoices):
    ACTIVE = "active", "Active"
    RETIRED = "retired", "Retired"


class OrdinanceRuleType(models.TextChoices):
    PERMITTED = "permitted", "Permitted"
    PROHIBITED = "prohibited", "Prohibited"
    CONDITIONAL = "conditional", "Conditional"
    EXCEPTION = "exception", "Exception"
    PENALTY = "penalty", "Penalty"
    MANAGEMENT = "management", "Management"
    GOVERNANCE = "governance", "Governance"
    OTHER = "other", "Other"


class OrdinanceRelationshipType(models.TextChoices):
    AMENDS = "amends", "Amends"
    REPLACES = "replaces", "Replaces"
    REPEALS = "repeals", "Repeals"
    REFERENCES = "references", "References"


class CoordinateSourceType(models.TextChoices):
    GEOGRAPHIC_DMS = "geographic-dms", "Geographic DMS"
    GEOGRAPHIC_DDM = "geographic-ddm", "Geographic DDM"
    GEOGRAPHIC_DECIMAL = "geographic-decimal", "Geographic decimal"
    PROJECTED_XY = "projected-xy", "Projected XY"
    PROJECTED = "projected", "Projected"
    LOCAL_GRID = "local-grid", "Local grid"
    BEARING_DISTANCE = "bearing-distance", "Bearing and distance"
    TEXTUAL_BOUNDARY = "textual-boundary", "Textual boundary"
    MAP_REFERENCE = "map-reference", "Map reference"
    UNKNOWN = "unknown", "Unknown"


class SpatialPointStatus(models.TextChoices):
    UNRESOLVED = "unresolved", "Unresolved"
    UNREVIEWED = "unreviewed", "Unreviewed"
    VERIFIED = "verified", "Verified"
    REJECTED = "rejected", "Rejected"


class AssessmentStatus(models.TextChoices):
    DRAFT = "draft", "Draft"
    SUBMITTED = "submitted", "Submitted"
    REVIEWED = "reviewed", "Reviewed"
    RETURNED = "returned", "Returned"


class AssessmentLifecycleStatus(models.TextChoices):
    """Administrative lifecycle of a MEAT assessment (migration 020), independent of AssessmentStatus."""

    ACTIVE = "active", "Active"
    INACTIVE = "inactive", "Inactive"


class IncidentReviewStatus(models.TextChoices):
    DRAFT = "draft", "Draft"
    PENDING_REVIEW = "pending_review", "Pending review"
    APPROVED = "approved", "Approved"
    RETURNED = "returned", "Returned"


class IncidentOperationalStatus(models.TextChoices):
    OPEN = "Open", "Open"
    INVESTIGATING = "Investigating", "Investigating"
    RESOLVED = "Resolved", "Resolved"
    ARCHIVED = "Archived", "Archived"


class IncidentSeverity(models.TextChoices):
    LOW = "Low", "Low"
    MEDIUM = "Medium", "Medium"
    HIGH = "High", "High"
    CRITICAL = "Critical", "Critical"


class IncidentPriority(models.TextChoices):
    LOW = "LOW", "Low"
    MEDIUM = "MEDIUM", "Medium"
    HIGH = "HIGH", "High"
    CRITICAL = "CRITICAL", "Critical"


class IncidentReportSource(models.TextChoices):
    STAFF_OBSERVATION = "staff_observation", "Staff observation"
    WITNESS_REPORT = "witness_report", "Witness report"
    PATROL_REPORT = "patrol_report", "Patrol report"
    PHONE_RADIO = "phone_radio", "Phone or radio"
    BARANGAY_AGENCY_REFERRAL = (
        "barangay_agency_referral",
        "Barangay or agency referral",
    )
    OTHER = "other", "Other"


class IncidentLocationCertainty(models.TextChoices):
    EXACT = "exact", "Exact"
    APPROXIMATE = "approximate", "Approximate"
    UNKNOWN = "unknown", "Unknown"


class EcosystemRecordKind(models.TextChoices):
    BASELINE = "baseline", "Baseline coverage"
    MONITORING = "monitoring", "Monitoring observation"


class ApprovalRequestType(models.TextChoices):
    ORDINANCE = "ordinance", "Ordinance"
    MPA_BOUNDARY = "mpa_boundary", "MPA boundary"
    MPA = "mpa", "MPA"
    MPA_COMPONENT = "mpa_component", "MPA component"


class ApprovalAction(models.TextChoices):
    CREATE = "create", "Create"
    UPDATE = "update", "Update"
    DELETE = "delete", "Delete"
    ARCHIVE = "archive", "Archive"
    RETIRE = "retire", "Retire"
    REACTIVATE = "reactivate", "Reactivate"
    # Ordinance legal lifecycle (B8b): each creates a new legal instrument plus a relationship to the target.
    AMEND = "amend", "Amend"
    REPLACE = "replace", "Replace"
    REPEAL = "repeal", "Repeal"


class ApprovalStatus(models.TextChoices):
    PENDING = "pending", "Pending"
    APPROVED = "approved", "Approved"
    REJECTED = "rejected", "Rejected"
