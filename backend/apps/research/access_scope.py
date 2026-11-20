"""Target authorization for the Research API (Phase 2C-C).

Two dimensions decide every research request:

  Dimension A  the dataset (the view's ``required_research_scope``), checked by
               HasResearchScope against the principal's EFFECTIVE scopes;
  Dimension B  the target records of that dataset, resolved HERE from the
               credential's grant and applied to every queryset / SQL statement.

Each dataset has its own target set (``TargetScope``): either every currently
eligible record (``all``, live eligibility) or an explicit set of ids
(``selected``). A client-supplied ``?mpa=`` / ``?ordinance=`` filter can only
narrow that set, never widen it. Missing authorization fails closed.

Records must ALSO pass the dataset's own eligibility selector; this module only
ever removes rows from those selectors' results.
"""

from dataclasses import dataclass
import uuid

from rest_framework.exceptions import PermissionDenied, ValidationError

from .scopes import ORDINANCES_READ

TARGET_KIND_MPA = "mpa"
TARGET_KIND_ORDINANCE = "ordinance"
TARGET_KINDS = frozenset({TARGET_KIND_MPA, TARGET_KIND_ORDINANCE})

MODE_ALL = "all"
MODE_SELECTED = "selected"

# Query parameter used to filter each target kind (list endpoints only).
FILTER_PARAMETER = {TARGET_KIND_MPA: "mpa", TARGET_KIND_ORDINANCE: "ordinance"}

NOT_AUTHORIZED = "This research API credential is not authorized for this dataset."


def target_kind_for_scope(scope: str) -> str:
    """Dataset -> target kind (mirrors the SQL CHECK of migration 016)."""
    return TARGET_KIND_ORDINANCE if scope == ORDINANCES_READ else TARGET_KIND_MPA


@dataclass(frozen=True)
class TargetScope:
    """The records of ONE dataset a credential may read.

    mode 'all'      -> every record the dataset's eligibility selector returns (ids ignored);
    mode 'selected' -> only records whose target id is in ``ids`` (may be empty: nothing).
    """

    mode: str
    ids: frozenset = frozenset()

    @property
    def is_all(self) -> bool:
        return self.mode == MODE_ALL

    def allows(self, target_id) -> bool:
        return self.is_all or target_id in self.ids

    def narrowed_to(self, target_id) -> "TargetScope":
        """Intersect with one client-requested id. Never widens: an id outside the
        grant yields an EMPTY selection (indistinguishable from a missing record)."""
        return TargetScope(MODE_SELECTED, frozenset({target_id}) if self.allows(target_id) else frozenset())


ALL_TARGETS = TargetScope(MODE_ALL)
NO_TARGETS = TargetScope(MODE_SELECTED)


def target_scope_for(principal, scope: str) -> TargetScope:
    """The principal's target set for a dataset. No grant for it -> 403 (fail closed)."""
    target = principal.target_scope(scope) if principal is not None and hasattr(principal, "target_scope") else None
    if target is None:
        raise PermissionDenied(NOT_AUTHORIZED)
    return target


def restrict_queryset(queryset, target: TargetScope, field: str):
    """Apply a target set to a Django queryset on ``field`` (e.g. 'mpa_id')."""
    if target.is_all:
        return queryset
    if not target.ids:
        return queryset.none()
    return queryset.filter(**{f"{field}__in": sorted(target.ids, key=str)})


def sql_target_clause(target: TargetScope, column: str):
    """Parameterized SQL fragment + params for raw selectors: (clause, params).

    `column` is a trusted, code-defined identifier (never client input); the ids
    always travel as a bound uuid[] parameter.
    """
    if target.is_all:
        return "TRUE", []
    return f"{column} = ANY(%s::uuid[])", [sorted((str(value) for value in target.ids))]


def parse_target_filter(request, target_kind: str):
    """Validated optional list filter for a dataset, or None.

    * the parameter for the OTHER target kind is rejected (400);
    * a repeated or malformed value is rejected (400);
    * the value is returned as a UUID; authorization is applied separately.
    """
    own = FILTER_PARAMETER[target_kind]
    for kind, name in FILTER_PARAMETER.items():
        if kind != target_kind and name in request.query_params:
            raise ValidationError({name: [f"This dataset is filtered by '{own}', not '{name}'."]})
    values = request.query_params.getlist(own)
    if not values:
        return None
    if len(values) != 1:
        raise ValidationError({own: ["Give at most one value."]})
    try:
        return uuid.UUID(values[0])
    except (TypeError, ValueError, AttributeError):
        raise ValidationError({own: ["Must be a valid UUID."]}) from None
