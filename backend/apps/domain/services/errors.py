from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class ValidationIssue:
    code: str
    message: str
    details: dict[str, Any] = field(default_factory=dict)


@dataclass
class ValidationResult:
    errors: list[ValidationIssue] = field(default_factory=list)
    warnings: list[ValidationIssue] = field(default_factory=list)
    metrics: dict[str, Any] = field(default_factory=dict)

    @property
    def valid(self) -> bool:
        return not self.errors

    def add_error(self, code: str, message: str, **details) -> None:
        self.errors.append(ValidationIssue(code, message, details))

    def add_warning(self, code: str, message: str, **details) -> None:
        self.warnings.append(ValidationIssue(code, message, details))

    def raise_if_invalid(self, error_type=None) -> None:
        if self.valid:
            return
        exception_type = error_type or DomainValidationError
        raise exception_type(self)


class DomainValidationError(Exception):
    domain_code = "domain_validation_error"

    def __init__(self, result: ValidationResult):
        self.result = result
        super().__init__("; ".join(issue.message for issue in result.errors))


class SpatialValidationError(DomainValidationError):
    domain_code = "spatial_validation_error"


class LifecycleValidationError(DomainValidationError):
    domain_code = "lifecycle_validation_error"


class PublicationValidationError(DomainValidationError):
    domain_code = "publication_validation_error"


class ScopeValidationError(DomainValidationError):
    domain_code = "scope_validation_error"


class LegalValidationError(DomainValidationError):
    domain_code = "legal_validation_error"
