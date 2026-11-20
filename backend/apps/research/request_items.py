"""Validation of item-based research access payloads (Phase 2C-D).

Pure parsing + validation; nothing is written here. Three payload families:

* researcher SUBMISSION   items[] = {scope, target_mode, target_ids?, description?}
* Admin DECISIONS         items[] = {request_item_id, decision, target_mode?, target_ids?,
                                     matched_target_ids?, resolution_note?}
* Admin DIRECT ISSUE      items[] = {scope, target_mode, target_ids?}

Legacy compatibility (until the Phase 2C-E frontend ships): ``requested_scopes`` /
``granted_scopes`` / ``scopes`` arrays are accepted and mean explicit ``all`` items
(per-dataset decisions for approvals). Supplying BOTH a legacy array and ``items``
is rejected as ambiguous.

Every message names the offending item (e.g. ``items[1].target_ids``) but never
says WHICH record id was unacceptable or why (no existence oracle).
"""

from dataclasses import dataclass, field
import uuid

from django.conf import settings

from .access_scope import target_kind_for_scope
from .scopes import ALLOWED_RESEARCH_SCOPES
from .services import ResearchClientValidationError
from .targets import catalog_selectable_ids, catalog_settings, eligible_target_ids, listing_enabled

MODES_REQUEST = ("selected", "assisted", "all")
MODES_GRANT = ("selected", "all")
DESCRIPTION_MAX = 1000
RESOLUTION_NOTE_MAX = 2000
UNAVAILABLE = "One or more of these records are not available for this dataset."


def max_targets_per_item():
    return int(getattr(settings, "RESEARCH_MAX_TARGETS_PER_ITEM", 100))


def _fail(message):
    raise ResearchClientValidationError(message)


def _uuid_list(value, path, *, allow_empty):
    if value is None:
        value = []
    if not isinstance(value, list):
        _fail(f"{path} must be a list of record ids.")
    if not value and not allow_empty:
        _fail(f"{path} must contain at least one record id.")
    if len(value) > max_targets_per_item():
        _fail(f"{path} may contain at most {max_targets_per_item()} record ids.")
    parsed = []
    for raw in value:
        if not isinstance(raw, str):
            _fail(f"{path} must contain record ids (UUID strings).")
        try:
            parsed.append(uuid.UUID(raw))
        except ValueError:
            _fail(f"{path} must contain valid record ids.")
    if len(set(parsed)) != len(parsed):
        _fail(f"{path} contains the same record more than once.")
    return parsed


def _items_list(value, *, legacy_value, legacy_name):
    if value is not None and legacy_value is not None:
        _fail(f"Send either items or {legacy_name}, not both.")
    if value is None:
        return None
    if not isinstance(value, list) or not value:
        _fail("items must be a non-empty list.")
    if len(value) > len(ALLOWED_RESEARCH_SCOPES):
        _fail(f"items may contain at most {len(ALLOWED_RESEARCH_SCOPES)} datasets.")
    return value


def _scope(raw, path):
    if not isinstance(raw, str) or raw not in ALLOWED_RESEARCH_SCOPES:
        _fail(f"{path} is not a supported dataset.")
    return raw


def _keys(raw, path, allowed):
    if not isinstance(raw, dict):
        _fail(f"{path} must be an object.")
    unknown = set(raw) - set(allowed)
    if unknown:
        _fail(f"{path} has unsupported fields: {', '.join(sorted(unknown))}.")


# ---------------------------------------------------------------------- submission
@dataclass(frozen=True)
class RequestedItem:
    scope: str
    target_mode: str
    description: str | None = None
    target_ids: tuple = ()

    @property
    def target_kind(self):
        return target_kind_for_scope(self.scope)


def parse_submission(*, items=None, requested_scopes=None):
    """-> list[RequestedItem] (atomic: the whole payload is valid or nothing is)."""
    raw_items = _items_list(items, legacy_value=requested_scopes, legacy_name="requested_scopes")
    if raw_items is None:
        return None  # legacy: caller normalizes requested_scopes into 'all' items
    flags = catalog_settings()
    parsed, seen = [], set()
    for index, raw in enumerate(raw_items):
        path = f"items[{index}]"
        _keys(raw, path, {"scope", "target_mode", "target_ids", "description"})
        scope = _scope(raw.get("scope"), f"{path}.scope")
        if scope in seen:
            _fail(f"{path}.scope repeats a dataset; give each dataset once.")
        seen.add(scope)
        mode = raw.get("target_mode")
        if mode not in MODES_REQUEST:
            _fail(f"{path}.target_mode must be selected, assisted or all.")
        description = raw.get("description")
        if mode == "assisted":
            if not isinstance(description, str) or not description.strip():
                _fail(f"{path}.description is required for assisted requests.")
            description = description.strip()
            if len(description) > DESCRIPTION_MAX:
                _fail(f"{path}.description must be at most {DESCRIPTION_MAX} characters.")
        elif description not in (None, ""):
            _fail(f"{path}.description is only used with assisted requests.")
        else:
            description = None
        if mode == "all":
            ids = _uuid_list(raw.get("target_ids"), f"{path}.target_ids", allow_empty=True)
            if ids:
                _fail(f"{path}.target_ids must be empty for all eligible records.")
        else:
            ids = _uuid_list(raw.get("target_ids"), f"{path}.target_ids", allow_empty=(mode == "assisted"))
        if ids:
            selectable = catalog_selectable_ids(scope, flags)
            if selectable is None:
                _fail(
                    f"{path}.target_ids: records of this dataset cannot be selected directly; "
                    "describe them in an assisted request instead."
                )
            if any(str(value) not in selectable for value in ids):
                _fail(f"{path}.target_ids: {UNAVAILABLE}")
        parsed.append(RequestedItem(scope=scope, target_mode=mode, description=description, target_ids=tuple(ids)))
    return parsed


def legacy_items(scopes):
    return [RequestedItem(scope=scope, target_mode="all") for scope in scopes]


# ----------------------------------------------------------------------- decisions
@dataclass
class ItemDecision:
    item: object  # ResearchAccessRequestItem
    approved: bool
    grant_mode: str | None = None          # 'all' | 'selected' (approved only)
    keep_target_ids: list = field(default_factory=list)      # researcher-origin rows kept
    matched_target_ids: list = field(default_factory=list)   # new admin_resolution rows (assisted)
    narrowed_target_ids: list = field(default_factory=list)  # admin_narrowed_all (all -> selected)
    resolution_note: str | None = None


def _researcher_targets(item):
    return {target.target_id: target for target in item.targets.all() if target.origin == "researcher"}


def parse_decisions(request_items, *, items=None, granted_scopes=None):
    """-> list[ItemDecision] covering EVERY request item; narrowing-only.

    `request_items` are the request's ResearchAccessRequestItem rows (targets prefetched).
    """
    raw_items = _items_list(items, legacy_value=granted_scopes, legacy_name="granted_scopes")
    by_id = {str(item.request_item_id): item for item in request_items}
    if raw_items is None:
        return None  # legacy: caller translates granted_scopes
    decisions, seen = [], set()
    for index, raw in enumerate(raw_items):
        path = f"items[{index}]"
        _keys(raw, path, {"request_item_id", "decision", "target_mode", "target_ids", "matched_target_ids", "resolution_note"})
        item = by_id.get(str(raw.get("request_item_id")))
        if item is None:
            _fail(f"{path}.request_item_id is not part of this request.")
        if item.request_item_id in seen:
            _fail(f"{path}.request_item_id is decided twice.")
        seen.add(item.request_item_id)
        decision = raw.get("decision")
        if decision == "rejected":
            if any(raw.get(key) not in (None, [], "") for key in ("target_mode", "target_ids", "matched_target_ids", "resolution_note")):
                _fail(f"{path}: a rejected dataset takes no targets or note.")
            decisions.append(ItemDecision(item=item, approved=False))
            continue
        if decision != "approved":
            _fail(f"{path}.decision must be approved or rejected.")
        decisions.append(_approved_decision(item, raw, path))
    missing = set(by_id) - {str(value) for value in seen}
    if missing:
        _fail("Decide every requested dataset (approve or reject each item).")
    return decisions


def _approved_decision(item, raw, path):
    researcher = _researcher_targets(item)
    mode = raw.get("target_mode") or ("all" if item.target_mode == "all" else "selected")
    if mode not in MODES_GRANT:
        _fail(f"{path}.target_mode must be selected or all.")
    note = raw.get("resolution_note")
    matched = _uuid_list(raw.get("matched_target_ids"), f"{path}.matched_target_ids", allow_empty=True)

    if item.target_mode == "all":
        if matched or note not in (None, ""):
            _fail(f"{path}: Admin matching only applies to assisted requests.")
        if mode == "all":
            if raw.get("target_ids"):
                _fail(f"{path}.target_ids must be empty to keep all eligible records.")
            return ItemDecision(item=item, approved=True, grant_mode="all")
        narrowed = _uuid_list(raw.get("target_ids"), f"{path}.target_ids", allow_empty=False)
        if eligible_target_ids(item.scope, narrowed) != set(narrowed):
            _fail(f"{path}.target_ids: {UNAVAILABLE}")
        return ItemDecision(item=item, approved=True, grant_mode="selected", narrowed_target_ids=narrowed)

    if mode == "all":
        _fail(f"{path}: a {item.target_mode} request can never become all eligible records.")
    raw_keep = raw.get("target_ids")
    keep = list(researcher) if raw_keep is None else _uuid_list(raw_keep, f"{path}.target_ids", allow_empty=True)
    if any(value not in researcher for value in keep):
        _fail(f"{path}.target_ids may only keep records the researcher selected (narrowing only).")

    if item.target_mode == "selected":
        if matched or note not in (None, ""):
            _fail(f"{path}: Admin matching only applies to assisted requests.")
        if not keep:
            _fail(f"{path}: keep at least one selected record, or reject this dataset.")
        return ItemDecision(item=item, approved=True, grant_mode="selected", keep_target_ids=keep)

    # assisted
    if any(value in researcher for value in matched):
        _fail(f"{path}.matched_target_ids repeats a record the researcher already selected.")
    if len(keep) + len(matched) > max_targets_per_item():
        _fail(f"{path}: at most {max_targets_per_item()} records per dataset.")
    if matched:
        if not isinstance(note, str) or not note.strip():
            _fail(f"{path}.resolution_note is required when matching records to the description.")
        note = note.strip()
        if len(note) > RESOLUTION_NOTE_MAX:
            _fail(f"{path}.resolution_note must be at most {RESOLUTION_NOTE_MAX} characters.")
        if eligible_target_ids(item.scope, matched) != set(matched):
            _fail(f"{path}.matched_target_ids: {UNAVAILABLE}")
    elif note not in (None, ""):
        _fail(f"{path}.resolution_note is only used with matched records.")
    else:
        note = None
    if not keep and not matched:
        _fail(f"{path}: an approved assisted dataset needs at least one record (keep or match), or reject it.")
    return ItemDecision(
        item=item, approved=True, grant_mode="selected", keep_target_ids=keep, matched_target_ids=matched,
        resolution_note=note,
    )


def legacy_decisions(request_items, granted_scopes):
    """granted_scopes (legacy approve payload) -> per-item decisions, approving each as requested."""
    granted = set(granted_scopes)
    decisions = []
    for item in request_items:
        if item.scope not in granted:
            decisions.append(ItemDecision(item=item, approved=False))
        elif item.target_mode == "all":
            decisions.append(ItemDecision(item=item, approved=True, grant_mode="all"))
        else:
            keep = list(_researcher_targets(item))
            if not keep:
                _fail(
                    f"The {item.scope} dataset was requested with a description only; "
                    "approve it with the items payload and match its records."
                )
            decisions.append(ItemDecision(item=item, approved=True, grant_mode="selected", keep_target_ids=keep))
    return decisions


# -------------------------------------------------------------------- direct issue
@dataclass(frozen=True)
class DirectItem:
    scope: str
    target_mode: str
    target_ids: tuple = ()


def parse_direct_items(items):
    """Admin direct issue: explicit selected/all per dataset (no assisted, no request)."""
    raw_items = _items_list(items, legacy_value=None, legacy_name="scopes")
    parsed, seen = [], set()
    for index, raw in enumerate(raw_items):
        path = f"items[{index}]"
        _keys(raw, path, {"scope", "target_mode", "target_ids"})
        scope = _scope(raw.get("scope"), f"{path}.scope")
        if scope in seen:
            _fail(f"{path}.scope repeats a dataset; give each dataset once.")
        seen.add(scope)
        mode = raw.get("target_mode")
        if mode not in MODES_GRANT:
            _fail(f"{path}.target_mode must be selected or all.")
        ids = _uuid_list(raw.get("target_ids"), f"{path}.target_ids", allow_empty=(mode == "all"))
        if mode == "all" and ids:
            _fail(f"{path}.target_ids must be empty for all eligible records.")
        if ids and eligible_target_ids(scope, ids) != set(ids):
            _fail(f"{path}.target_ids: {UNAVAILABLE}")
        parsed.append(DirectItem(scope=scope, target_mode=mode, target_ids=tuple(ids)))
    return parsed


__all__ = [
    "RequestedItem", "ItemDecision", "DirectItem", "parse_submission", "legacy_items", "parse_decisions",
    "legacy_decisions", "parse_direct_items", "max_targets_per_item", "listing_enabled",
]
