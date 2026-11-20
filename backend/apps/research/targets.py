"""Target records: eligibility, public catalog and labels (Phase 2C-D).

Three different sets, never mixed up:

* RESEARCH-ELIGIBLE targets of a dataset (``eligible_target_ids``): what an Admin
  may grant. Mirrors each dataset's own selector at the target level:
    mpas / spatial            MPA active, not archived, not deleted
    ecosystems / MEAT / stats MPA not deleted (archived/inactive MPAs keep history)
    ordinances                ordinance not deleted
* PUBLIC CATALOG targets (``catalog_rows`` / ``catalog_selectable_ids``): what an
  anonymous researcher may see and pick. Only identities the public site already
  discloses (the public map's own MPAs), plus ordinance number/title ONLY when an
  Admin enabled ``researchCatalog.listOrdinances`` (and publicMap.showOrdinanceInformation).
  Always a subset of the research-eligible set.
* Labels for targets that a specific Admin or claim holder is already entitled to see.

A researcher's directly selected ids are validated against the CATALOG set, so the
request form can never be used as an existence oracle for unlisted records; those
are requested through the assisted path instead.
"""

from django.db.models import Q

from apps.domain.models import Mpa, Ordinance, OrdinanceMpa

from .access_scope import TARGET_KIND_MPA, TARGET_KIND_ORDINANCE, target_kind_for_scope
from .scopes import MPAS_READ, SPATIAL_READ

_STRICT_MPA_SCOPES = frozenset({MPAS_READ, SPATIAL_READ})
SEARCH_MAX_LENGTH = 100


# ------------------------------------------------------------ research eligibility
def eligible_mpas_for(scope):
    queryset = Mpa.objects.filter(deleted_at__isnull=True)
    if scope in _STRICT_MPA_SCOPES:
        queryset = queryset.filter(status="active", archived_at__isnull=True)
    return queryset


def eligible_ordinances():
    return Ordinance.objects.filter(deleted_at__isnull=True)


def eligible_target_ids(scope, ids):
    """The subset of `ids` an Admin may grant for `scope` (research eligibility)."""
    ids = list(ids)
    if not ids:
        return set()
    if target_kind_for_scope(scope) == TARGET_KIND_ORDINANCE:
        return set(eligible_ordinances().filter(ordinance_id__in=ids).values_list("ordinance_id", flat=True))
    return set(eligible_mpas_for(scope).filter(mpa_id__in=ids).values_list("mpa_id", flat=True))


# ------------------------------------------------------------------ public catalog
def catalog_settings():
    """Effective catalog switches (fail closed: anything unexpected disables listing)."""
    from apps.api.system_settings import _ensure_default_settings

    settings = _ensure_default_settings()
    catalog = settings.get("researchCatalog") or {}
    public_map = settings.get("publicMap") or {}
    enabled = catalog.get("enabled") is True
    return {
        "enabled": enabled,
        "mpas": enabled and catalog.get("listMpas") is True and public_map.get("showMpaInformation") is True,
        "ordinances": enabled
        and catalog.get("listOrdinances") is True
        and public_map.get("showOrdinanceInformation") is True,
    }


def _public_mpa_rows():
    from apps.api.public_mpa_views import public_mpa_payload

    return [
        {"id": row["id"], "name": row["name"], "mpa_type": row.get("mpa_type"), "barangay": row.get("barangay")}
        for row in public_mpa_payload()
    ]


def listing_enabled(scope, flags=None):
    flags = flags or catalog_settings()
    kind = target_kind_for_scope(scope)
    return flags["ordinances"] if kind == TARGET_KIND_ORDINANCE else flags["mpas"]


def catalog_rows(scope, *, search="", flags=None):
    """Public catalog entries for one dataset, or None when its listing is disabled.

    MPA rows come from the public map payload (identity fields only), intersected with
    the dataset's research eligibility. Ordinance rows (only when enabled) are the
    non-deleted ordinances linked to at least one public-map MPA: id, number, title.
    No counts, links, statuses, contents or notes.
    """
    flags = flags or catalog_settings()
    if not listing_enabled(scope, flags):
        return None
    search = (search or "").strip().lower()
    public_mpas = _public_mpa_rows()
    public_ids = [row["id"] for row in public_mpas]
    if target_kind_for_scope(scope) == TARGET_KIND_MPA:
        eligible = {str(value) for value in eligible_target_ids(scope, public_ids)}
        rows = [row for row in public_mpas if row["id"] in eligible]
        if search:
            rows = [row for row in rows if search in (row["name"] or "").lower() or search in (row["barangay"] or "").lower()]
        return sorted(rows, key=lambda row: ((row["name"] or "").lower(), row["id"]))

    linked = OrdinanceMpa.objects.filter(mpa_id__in=public_ids).values("ordinance_id")
    queryset = eligible_ordinances().filter(ordinance_id__in=linked)
    if search:
        queryset = queryset.filter(Q(ordinance_number__icontains=search) | Q(title__icontains=search))
    return [
        {"id": str(row["ordinance_id"]), "ordinance_number": row["ordinance_number"], "title": row["title"]}
        for row in queryset.order_by("ordinance_number", "ordinance_id").values("ordinance_id", "ordinance_number", "title")
    ]


def catalog_selectable_ids(scope, flags=None):
    """Ids a researcher may select directly for `scope`, or None if listing is disabled."""
    rows = catalog_rows(scope, flags=flags)
    if rows is None:
        return None
    return {row["id"] for row in rows}


# ------------------------------------------------------------------------- labels
def target_labels(mpa_ids=(), ordinance_ids=()):
    """{id: label} for already-authorized viewers (Admin review, claim preview)."""
    labels = {}
    if mpa_ids:
        labels.update({row[0]: row[1] for row in Mpa.objects.filter(mpa_id__in=list(mpa_ids)).values_list("mpa_id", "name")})
    if ordinance_ids:
        for ordinance_id, number, title in Ordinance.objects.filter(ordinance_id__in=list(ordinance_ids)).values_list(
            "ordinance_id", "ordinance_number", "title"
        ):
            labels[ordinance_id] = f"{number} — {title}"
    return labels
