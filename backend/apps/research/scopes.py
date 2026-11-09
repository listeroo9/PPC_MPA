"""Read-only Research API scopes.

There are deliberately no write scopes. Keep this list in sync with the
CHECK constraints in database/migrations/011_research_api_credentials.sql.

Release policy notes for later phases:
- ecosystems:read is defined but is NOT served yet. Phase 7A added the release
  rule (ecosystem_records.verification_status = 'verified': Admin-verified,
  complete, sourced, canonical hectares, never SIMULATED, immutable until
  returned to unreviewed); a later phase may serve ONLY verified records.
  Until then no ecosystem endpoint exists.
- effectiveness:read (Phase 5) will return reviewed assessments only and will
  not expose evaluator or reviewer user identities by default.
- incidents:read is intentionally not defined.
"""

MPAS_READ = "mpas:read"
SPATIAL_READ = "spatial:read"
ORDINANCES_READ = "ordinances:read"
ECOSYSTEMS_READ = "ecosystems:read"
EFFECTIVENESS_READ = "effectiveness:read"

ALLOWED_RESEARCH_SCOPES = frozenset(
    {
        MPAS_READ,
        SPATIAL_READ,
        ORDINANCES_READ,
        ECOSYSTEMS_READ,
        EFFECTIVENESS_READ,
    }
)


class InvalidResearchScope(ValueError):
    pass


def normalize_research_scopes(scopes) -> list[str]:
    """Validate and return a sorted, de-duplicated list of allowed scopes."""
    if isinstance(scopes, str) or scopes is None:
        raise InvalidResearchScope("Scopes must be a list of scope names.")
    normalized = set()
    for scope in scopes:
        if not isinstance(scope, str) or scope.strip() not in ALLOWED_RESEARCH_SCOPES:
            raise InvalidResearchScope(f"Unsupported research API scope: {scope!r}.")
        normalized.add(scope.strip())
    if not normalized:
        raise InvalidResearchScope("At least one research API scope is required.")
    return sorted(normalized)
