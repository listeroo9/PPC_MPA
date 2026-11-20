from dataclasses import dataclass
from datetime import datetime
from uuid import UUID


@dataclass(frozen=True)
class ResearchPrincipal:
    """Authenticated Research API client for request.user / request.auth.

    Deliberately NOT a domain User: it has no role, so every existing
    operational permission (IsAdmin / IsStaff / IsAdminOrStaff) denies it.
    It holds no token material.

    ``scopes`` are the EFFECTIVE datasets: the credential's own scopes
    intersected with the unrevoked items of its usable grant (Phase 2C-C).
    ``grants`` maps each effective dataset to its TargetScope (see
    access_scope); it is a tuple of pairs so the principal stays hashable.
    """

    client_id: UUID
    client_name: str
    organization: str
    token_prefix: str
    scopes: frozenset[str]
    expires_at: datetime | None = None
    grant_id: UUID | None = None
    # ((scope, TargetScope, grant_item_id), ...) for every effective scope.
    grants: tuple = ()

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

    def target_scope(self, scope: str):
        """TargetScope for an effective dataset, else None (callers fail closed)."""
        if scope not in self.scopes:
            return None
        for granted_scope, target, _ in self.grants:
            if granted_scope == scope:
                return target
        return None

    def grant_item_id(self, scope: str):
        for granted_scope, _, item_id in self.grants:
            if granted_scope == scope:
                return item_id
        return None

    def __str__(self):
        return f"Research client {self.client_name} ({self.token_prefix})"
