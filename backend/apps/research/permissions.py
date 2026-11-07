from rest_framework.permissions import BasePermission

from .principal import ResearchPrincipal
from .scopes import ALLOWED_RESEARCH_SCOPES


class IsResearchClient(BasePermission):
    """Only an authenticated Research API principal (never a dashboard user).

    With no credential DRF turns this denial into 401 (NotAuthenticated).
    """

    def has_permission(self, request, view):
        return isinstance(request.user, ResearchPrincipal)


class HasResearchScope(BasePermission):
    """Valid research client that lacks the view's required scope -> 403.

    The scope comes from ``fixed_scope`` (see RequireResearchScope) or the
    view's ``required_research_scope``. A view with no valid scope fails closed.
    """

    message = "This research API credential does not include the scope required for this resource."
    fixed_scope: str | None = None

    def required_scope(self, view):
        return self.fixed_scope or getattr(view, "required_research_scope", None)

    def has_permission(self, request, view):
        principal = request.user
        scope = self.required_scope(view)
        return (
            isinstance(principal, ResearchPrincipal)
            and scope in ALLOWED_RESEARCH_SCOPES
            and principal.has_scope(scope)
        )


def RequireResearchScope(scope: str) -> type[HasResearchScope]:
    """Permission-class factory, e.g. permission_classes = [IsResearchClient, RequireResearchScope("mpas:read")]."""
    if scope not in ALLOWED_RESEARCH_SCOPES:
        raise ValueError(f"Unsupported research API scope: {scope!r}.")
    return type(
        f"RequireResearchScope[{scope}]",
        (HasResearchScope,),
        {"fixed_scope": scope},
    )
