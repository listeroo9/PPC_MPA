from apps.domain.services.errors import DomainValidationError, ValidationResult


class ApprovalWorkflowError(DomainValidationError):
    domain_code = "approval_workflow_error"


class ApprovalPermissionError(ApprovalWorkflowError):
    domain_code = "approval_permission_denied"


class ApprovalRequestNotFound(ApprovalWorkflowError):
    domain_code = "approval_request_not_found"


class ApprovalRequestFinalized(ApprovalWorkflowError):
    domain_code = "approval_request_finalized"


class ApprovalRequestConflict(ApprovalWorkflowError):
    domain_code = "approval_request_conflict"


class UnsupportedApprovalOperation(ApprovalWorkflowError):
    domain_code = "unsupported_approval_operation"


def workflow_error(error_type, code, message, **details):
    result = ValidationResult()
    result.add_error(code, message, **details)
    return error_type(result)
