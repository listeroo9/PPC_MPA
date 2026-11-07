from dataclasses import dataclass
from datetime import datetime
from uuid import UUID


@dataclass(frozen=True)
class ResearchPrincipal:
    """Authenticated Research API client for request.user / request.auth.

    Deliberately NOT a domain User: it has no role, so every existing
    operational permission (IsAdmin / IsStaff / IsAdminOrStaff) denies it.
    It holds no token material.
    """

    client_id: UUID
    client_name: str
    organization: str
    token_prefix: str
    scopes: frozenset[str]
    expires_at: datetime | None = None

    is_authenticated = True
    is_anonymous = False
    is_research_client = True
    # Defence in depth for operational permission classes that inspect these.
    role_code = None
    status = "research_client"
    must_change_password = False

    @property
    def pk(self):
        return self.client_id

    def has_scope(self, scope: str) -> bool:
        return scope in self.scopes

    def __str__(self):
        return f"Research client {self.client_name} ({self.token_prefix})"
