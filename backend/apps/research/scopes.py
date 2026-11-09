"""Read-only Research API scopes.

There are deliberately no write scopes. Keep this list in sync with the
CHECK constraints in database/migrations/011_research_api_credentials.sql
and 014_incident_stats_scope.sql.

Release policy notes for later phases:
- ecosystems:read serves ONLY verified ecosystem records (Phase 7B). The
  release rule is ecosystem_records.verification_status = 'verified'
  (Phase 7A: Admin-verified, complete, sourced, canonical hectares, never
  SIMULATED, immutable until returned to unreviewed). Unreviewed records are
  never exposed and provenance is not part of the Research contract.
- effectiveness:read (Phase 5) will return reviewed assessments only and will
  not expose evaluator or reviewer user identities by default.
- incident-stats:read serves ONLY anonymous aggregated incident statistics (Phase 8A): one row per MPA and
  reporting year, never raw incidents. incidents:read (raw incident access) is intentionally not defined.
"""

MPAS_READ = "mpas:read"
SPATIAL_READ = "spatial:read"
ORDINANCES_READ = "ordinances:read"
ECOSYSTEMS_READ = "ecosystems:read"
EFFECTIVENESS_READ = "effectiveness:read"
INCIDENT_STATS_READ = "incident-stats:read"

ALLOWED_RESEARCH_SCOPES = frozenset(
    {
        MPAS_READ,
        SPATIAL_READ,
        ORDINANCES_READ,
        ECOSYSTEMS_READ,
        EFFECTIVENESS_READ,
        INCIDENT_STATS_READ,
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
