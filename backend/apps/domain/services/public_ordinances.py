"""Anonymous, read-only ordinance projection for publicly eligible MPAs.

The governing ordinance is decided only by the shared resolver. This module adds
publication gates (retired and not-yet-effective instruments, unexplained terminal
statuses) and reads explicit columns, so internal fields (notes, provenance, source
references, users, audit data) are never loaded.
"""

from collections import defaultdict
from uuid import UUID

from django.utils import timezone

from apps.domain.models import Ordinance, OrdinanceDate, OrdinanceRule
from apps.domain.selectors.legal import legal_resolutions_for_mpas

PUBLIC_RULE_TYPES = ("permitted", "prohibited", "conditional", "exception", "penalty")
_TERMINAL_STATUSES = {"replaced", "repealed"}


def empty_projection(state):
    return {"state": state, "ordinance": None, "amendment": None}


def _load(ordinance_ids):
    ordinances = {
        row["ordinance_id"]: row
        for row in Ordinance.objects.filter(
            ordinance_id__in=ordinance_ids, deleted_at__isnull=True
        ).values(
            "ordinance_id", "ordinance_number", "title", "issuing_body",
            "legal_status", "lifecycle_status", "date_enacted", "effectivity_date",
        )
    }
    dates, rules = defaultdict(list), defaultdict(list)
    for row in (
        OrdinanceDate.objects.filter(ordinance_id__in=ordinance_ids)
        .exclude(verification_status="rejected")
        .order_by("date_value", "date_role")
        .values("ordinance_id", "date_role", "date_value")
    ):
        dates[row["ordinance_id"]].append(
            {"role": row["date_role"], "date": row["date_value"]}
        )
    for row in (
        OrdinanceRule.objects.filter(
            ordinance_id__in=ordinance_ids, rule_type__in=PUBLIC_RULE_TYPES
        )
        .exclude(verification_status="rejected")
        .order_by("created_at", "rule_id")
        .values(
            "ordinance_id", "rule_id", "rule_type", "rule_label", "description",
            "icon_key", "spatial_component_id", "penalty_amount", "penalty_currency",
        )
    ):
        rules[row["ordinance_id"]].append(row)
    return ordinances, dates, rules


def _instrument(row, dates, rules, components, *, with_rules):
    visible = []
    for rule in rules[row["ordinance_id"]] if with_rules else ():
        component_id = (
            str(rule["spatial_component_id"]) if rule["spatial_component_id"] else None
        )
        # An ordinance may cover several MPAs: a component rule belongs only to
        # the MPA that publishes that component.
        if component_id is not None and component_id not in components:
            continue
        visible.append({
            "id": rule["rule_id"],
            "type": rule["rule_type"],
            "label": rule["rule_label"],
            "description": rule["description"],
            "icon_key": rule["icon_key"],
            "scope_type": "component" if component_id else "entire_mpa",
            "component_id": component_id,
            "component_name": components.get(component_id),
            "penalty_amount": rule["penalty_amount"],
            "penalty_currency": rule["penalty_currency"],
        })
    return {
        "number": row["ordinance_number"],
        "title": row["title"],
        "issuing_body": row["issuing_body"],
        "legal_status": row["legal_status"],
        "date_enacted": row["date_enacted"],
        "effectivity_date": row["effectivity_date"],
        "dates": dates[row["ordinance_id"]],
        "rules": visible,
    }


def _project(resolution, ordinances, dates, rules, components, today):
    state = resolution["state"]
    if state in {"none", "repealed", "replaced"}:
        return empty_projection(state)
    if state not in {"current", "amended"}:
        return empty_projection("undetermined")

    current_id = resolution["current_ordinance_id"]
    row = ordinances.get(current_id)
    if row is None:
        return empty_projection("undetermined")
    if row["lifecycle_status"] != "active":
        return empty_projection("not_disclosed")
    explained = any(
        item["target_ordinance_id"] == current_id
        for item in resolution["scheduled_relationships"]
    )
    if row["legal_status"] in _TERMINAL_STATUSES and not explained:
        return empty_projection("undetermined")
    if row["effectivity_date"] is not None and row["effectivity_date"] > today:
        return {
            **empty_projection("not_yet_effective"),
            "ordinance": _instrument(row, dates, rules, components, with_rules=False),
        }

    amendment = None
    if state == "amended":
        amending = ordinances.get(
            resolution["latest_amendment_context"]["ordinance_id"]
        )
        if (
            amending is None
            or amending["lifecycle_status"] != "active"
            or amending["legal_status"] in _TERMINAL_STATUSES
            or (
                amending["effectivity_date"] is not None
                and amending["effectivity_date"] > today
            )
        ):
            return empty_projection("undetermined")
        amendment = _instrument(amending, dates, rules, components, with_rules=True)
    return {
        "state": state,
        "ordinance": _instrument(row, dates, rules, components, with_rules=True),
        "amendment": amendment,
    }


def project_public_ordinances(public_mpas, as_of=None):
    """Project every MPA of the public MPA payload, keyed by MPA id, in a fixed number of queries."""
    today = as_of or timezone.localdate()
    resolutions = {
        str(mpa_id): resolution
        for mpa_id, resolution in legal_resolutions_for_mpas(
            [UUID(mpa["id"]) for mpa in public_mpas], as_of=today
        ).items()
    }
    ids = set()
    for resolution in resolutions.values():
        if resolution["current_ordinance_id"]:
            ids.add(resolution["current_ordinance_id"])
        if resolution["latest_amendment_context"]:
            ids.add(resolution["latest_amendment_context"]["ordinance_id"])
    ordinances, dates, rules = _load(ids)
    return {
        mpa["id"]: _project(
            resolutions[mpa["id"]],
            ordinances,
            dates,
            rules,
            {item["id"]: item["name"] for item in mpa["spatial_components"]},
            today,
        )
        for mpa in public_mpas
    }
