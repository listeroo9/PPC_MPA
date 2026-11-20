"""Base class for researcher-facing endpoints.

Every research data view must subclass ResearchAPIView and declare BOTH:

  required_research_scope  the dataset (Dimension A), one of ALLOWED_RESEARCH_SCOPES;
  research_target_kind     'mpa' or 'ordinance' (Dimension B), matching the dataset.

A class that defines a request handler without these declarations fails to
load (ImproperlyConfigured). The only exception is a view that sets
``research_scope_exempt = True`` (the researcher's own access summary); it must
not declare a dataset and must restrict itself to the caller's own grant.
"""

from django.core.exceptions import ImproperlyConfigured
from rest_framework.exceptions import ParseError
from rest_framework.views import APIView

from .access_log import record_research_access
from .access_scope import (
    FILTER_PARAMETER,
    TARGET_KINDS,
    parse_target_filter,
    target_kind_for_scope,
    target_scope_for,
)
from .authentication import ResearchAPIAuthentication
from .permissions import HasResearchScope, IsResearchClient
from .principal import ResearchPrincipal
from .scopes import ALLOWED_RESEARCH_SCOPES
from .throttles import ResearchClientRateThrottle, ResearchCredentialAttemptRateThrottle

READ_ONLY_METHODS = frozenset({"get", "head", "options"})
# Credentials must only arrive in the Authorization header.
_QUERY_CREDENTIAL_PARAMETERS = frozenset(
    {"api_key", "apikey", "key", "token", "access_token", "auth", "authorization", "bearer"}
)
_HANDLER_NAMES = ("get", "head")


def _declared(cls, name, default=None):
    for klass in cls.__mro__:
        if name in klass.__dict__:
            return klass.__dict__[name]
    return default


class ResearchAPIView(APIView):
    # Only the research authenticator: dashboard JWTs never authenticate here,
    # and research tokens never reach the operational JWT stack.
    authentication_classes = [ResearchAPIAuthentication]
    permission_classes = [IsResearchClient, HasResearchScope]
    throttle_classes = [ResearchClientRateThrottle]
    http_method_names = ["get", "head", "options"]
    required_research_scope: str | None = None
    research_target_kind: str | None = None
    research_scope_exempt: bool = False

    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__(**kwargs)
        scope = cls.__dict__.get("required_research_scope")
        if scope is not None and scope not in ALLOWED_RESEARCH_SCOPES:
            raise ImproperlyConfigured(f"{cls.__name__} declares unsupported research scope {scope!r}.")
        extra_methods = set(cls.http_method_names) - READ_ONLY_METHODS
        if extra_methods:
            raise ImproperlyConfigured(
                f"{cls.__name__} is a Research API view and must be read-only; "
                f"remove {sorted(extra_methods)}."
            )

        # Phase 2C-C: dataset + target declarations, evaluated on the effective class.
        effective_scope = _declared(cls, "required_research_scope")
        kind = _declared(cls, "research_target_kind")
        exempt = _declared(cls, "research_scope_exempt", False)
        if exempt:
            if effective_scope is not None or kind is not None:
                raise ImproperlyConfigured(
                    f"{cls.__name__} is scope-exempt and must not declare a dataset or target kind."
                )
            if HasResearchScope in _declared(cls, "permission_classes", ()):
                raise ImproperlyConfigured(
                    f"{cls.__name__} is scope-exempt; use permission_classes = [IsResearchClient]."
                )
            return
        if kind is not None and kind not in TARGET_KINDS:
            raise ImproperlyConfigured(f"{cls.__name__} declares unsupported research target kind {kind!r}.")
        if effective_scope is not None:
            if kind is None:
                raise ImproperlyConfigured(
                    f"{cls.__name__} declares dataset {effective_scope!r} but no research_target_kind."
                )
            if kind != target_kind_for_scope(effective_scope):
                raise ImproperlyConfigured(
                    f"{cls.__name__}: dataset {effective_scope!r} is targeted by "
                    f"{target_kind_for_scope(effective_scope)!r}, not {kind!r}."
                )
        elif any(handler in cls.__dict__ for handler in _HANDLER_NAMES):
            raise ImproperlyConfigured(
                f"{cls.__name__} handles requests but declares no research dataset (required_research_scope)."
            )

    def initial(self, request, *args, **kwargs):
        if any(name.lower() in _QUERY_CREDENTIAL_PARAMETERS for name in request.query_params):
            raise ParseError(
                "Research API credentials must be sent only in the Authorization header."
            )
        attempt_throttle = ResearchCredentialAttemptRateThrottle()
        if not attempt_throttle.allow_request(request, self):
            self.throttled(request, attempt_throttle.wait())
        super().initial(request, *args, **kwargs)

    # ---------------------------------------------------------------- targets
    def research_targets(self, *, allow_filter=False):
        """The records this request may read for the view's dataset (TargetScope).

        Grant-derived; fails closed (403) when the dataset is not granted. With
        ``allow_filter`` (list endpoints) a validated ?mpa= / ?ordinance= value
        narrows the set and is remembered for pagination links and the access log.
        """
        target = target_scope_for(self.request.user, self.required_research_scope)
        if allow_filter:
            requested = parse_target_filter(self.request, self.research_target_kind)
            if requested is not None:
                self.research_target_filter = requested
                target = target.narrowed_to(requested)
        return target

    def research_filter_query(self):
        """Validated filter to carry in pagination links ({} when none)."""
        requested = getattr(self, "research_target_filter", None)
        if requested is None:
            return {}
        return {FILTER_PARAMETER[self.research_target_kind]: str(requested)}

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        # Read the cached principal only; never trigger authentication here.
        principal = vars(request).get("_user")
        if isinstance(principal, ResearchPrincipal):
            record_research_access(
                principal=principal,
                request=request,
                status_code=response.status_code,
                scope=self.required_research_scope,
                result_count=getattr(self, "research_result_count", None),
                grant_item_id=principal.grant_item_id(self.required_research_scope)
                if self.required_research_scope
                else None,
                target_filter_id=getattr(self, "research_target_filter", None),
            )
        return response
