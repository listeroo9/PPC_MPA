"""UX-11B Stage 3: integrity safeguard for corrections of an ordinance's enactment and effectivity dates.

``correct_ordinance`` uses ``LegalDateCorrection`` only when ``date_enacted`` or ``effectivity_date`` actually changes (including
clearing). It reuses the existing legal semantics; it adds no chronology rule of its own:

* the existing date-floor rule (``services.legal.effective_date_floor_issue``): an explicit relationship effective date may not
  precede its target's effectivity, else enactment, date;
* the existing legal resolution (``selectors.legal``): each affected MPA's state and governing ordinance, and each affected
  ordinance's legal effect, today and on every future date the correction or the affected relationships involve. A state that
  becomes "ambiguous" is the same newly-ambiguous outcome the legal-layer operations already refuse.

Measurement is before/after in the caller's transaction: the "before" state is read once the rows are locked, the correction is
written, and the "after" state is read from the database (so legal resolution sees the corrected dates exactly as it will after
commit). A refused correction raises, and the caller's transaction rolls every write back.

Policy:

* refused (``legal_date_correction_conflict``): a floor violation that is newly introduced or made larger, or a legal outcome that
  becomes ambiguous. A confirmation cannot override this.
* allowed: unchanged or reduced historical violations, resolved violations, and chronology that is unknown before and after.
  Historical relationships are never rewritten.
* confirmation required (``legal_impact_confirmation_required``): a valid correction that changes an affected MPA's state or
  governing ordinance, an ordinance's legal effect, makes a floor unknown, or moves the ordinance's effectivity across today (public
  "not yet effective" disclosure). The confirmation is a fingerprint of the exact date changes and the assessed impact; any change
  of either requires a new confirmation.

Locking: the caller has locked the corrected ordinance. This also locks (ordered by id) every ordinance the corrected one acts on as
the source of an amends/replaces/repeals relationship. Every relationship-creating path locks its target ordinance row and creates
a new source, so a relationship that could change what is assessed here either waits for this transaction or is visible to it.
"""

import hashlib
import json

from django.db.models import Q
from django.utils import timezone

from apps.domain.models import Mpa, Ordinance, OrdinanceMpa, OrdinanceRelationship
from apps.domain.selectors import legal as legal_selectors

from .errors import LegalValidationError, ValidationResult
from .legal import effective_date_floor, relationship_effective_date

LEGAL_DATE_FIELDS = ("date_enacted", "effectivity_date")
CONFLICT_CODE = "legal_date_correction_conflict"
CONFIRMATION_CODE = "legal_impact_confirmation_required"
INCOMPLETE_CODE = "legal_date_assessment_incomplete"
LEGAL_DATE_CODES = (CONFLICT_CODE, CONFIRMATION_CODE, INCOMPLETE_CODE)
_EFFECT_TYPES = ("amends", "replaces", "repeals")
# A resource bound, not a sample: legal resolution only changes on a relationship effective date, so every distinct future
# effective date in scope is assessed. A correction whose scope has more than this many is refused as not assessable (never
# truncated, never confirmable).
MAX_ASSESSED_EVENT_DATES = 200


def _iso(value):
    return value.isoformat() if value is not None else None


def changed_legal_dates(ordinance, metadata):
    """{field: (before, after)} for the legal dates this correction actually changes."""
    return {
        field: (getattr(ordinance, field), metadata[field])
        for field in LEGAL_DATE_FIELDS
        if field in metadata and metadata[field] != getattr(ordinance, field)
    }


class LegalDateCorrection:
    def __init__(self, ordinance, changes, *, association_mpa_ids=()):
        """
        ``association_mpa_ids``: every MPA the same correction adds, removes, replaces or updates. They are assessed with the MPAs
        linked now, so the comparison covers the union of the associations before and after the correction.
        """
        self.ordinance_id = ordinance.ordinance_id
        self.ordinance_number = ordinance.ordinance_number
        self.changes = changes
        self.today = timezone.localdate()
        outgoing = list(
            OrdinanceRelationship.objects.filter(source_ordinance_id=self.ordinance_id, relationship_type__in=_EFFECT_TYPES)
        )
        target_ids = {row.target_ordinance_id for row in outgoing}
        # Relationships TARGETING the corrected ordinance: their explicit effective dates are checked against its floor. New ones
        # cannot appear meanwhile (creating one locks this ordinance's row, which the caller holds).
        self.incoming = list(
            OrdinanceRelationship.objects.filter(target_ordinance_id=self.ordinance_id, relationship_type__in=_EFFECT_TYPES)
            .select_related("source_ordinance")
            .order_by("relationship_id")
        )
        related_ids = {self.ordinance_id, *target_ids, *(row.source_ordinance_id for row in self.incoming)}
        self.mpa_ids = sorted(
            set(OrdinanceMpa.objects.filter(ordinance_id__in=related_ids).values_list("mpa_id", flat=True))
            | set(association_mpa_ids),
            key=str,
        )
        # The dependency scope of the assessed outcomes: an MPA's resolution only uses ordinances linked to it and relationships
        # between them; an ordinance's effect uses the relationships acting on it.
        scope_ids = (
            set(OrdinanceMpa.objects.filter(mpa_id__in=self.mpa_ids).values_list("ordinance_id", flat=True)) | related_ids
        )
        # Lock that scope in one consistent order (ordinances by id, then MPAs by id), after the corrected ordinance the caller
        # already holds: a relationship affecting an assessed outcome is created only while holding its target ordinance's lock,
        # and an association is changed only while holding the MPA's lock, so neither can change the scope until this commits.
        list(
            Ordinance.objects.select_for_update()
            .filter(pk__in=scope_ids - {self.ordinance_id})
            .order_by("ordinance_id")
            .values_list("pk", flat=True)
        )
        list(Mpa.objects.select_for_update().filter(pk__in=self.mpa_ids).order_by("mpa_id").values_list("pk", flat=True))
        self.effect_ids = [self.ordinance_id, *sorted(target_ids, key=str)]
        self.dates = [self.today] + self._event_dates(scope_ids)
        self.before = self._measure(ordinance)

    def _event_dates(self, scope_ids):
        """
        Every distinct future date on which an assessed outcome can change, before or after the correction: the effective date of
        each relationship in scope (explicit, else its source's effectivity, else enactment, as legal resolution reads it), the
        corrected ordinance's dates before and after, and the fallback dates its undated relationships take after the correction.
        """
        relationships = list(
            OrdinanceRelationship.objects.filter(relationship_type__in=_EFFECT_TYPES)
            .filter(Q(source_ordinance_id__in=scope_ids) | Q(target_ordinance_id__in=scope_ids))
            .select_related("source_ordinance")
        )
        after = {field: value for field, (_before, value) in self.changes.items()}
        candidates = {value for pair in self.changes.values() for value in pair if value is not None}
        for row in relationships:
            candidates.add(relationship_effective_date(row, row.source_ordinance))
            if row.source_ordinance_id == self.ordinance_id and row.effective_date is None:
                source = row.source_ordinance
                candidates.add(
                    after.get("effectivity_date", source.effectivity_date) or after.get("date_enacted", source.date_enacted)
                )
        future = sorted({day for day in candidates if day is not None and day > self.today})
        if len(future) > MAX_ASSESSED_EVENT_DATES:
            result = ValidationResult()
            result.add_error(
                INCOMPLETE_CODE,
                f"This correction affects {len(future)} future legal event dates, more than can be assessed completely "
                f"({MAX_ASSESSED_EVENT_DATES}), so it cannot be saved. Nothing was changed.",
                event_dates=len(future),
                limit=MAX_ASSESSED_EVENT_DATES,
            )
            raise LegalValidationError(result)
        return future

    # --- measurement -----------------------------------------------------------------------------------------------

    def _measure(self, ordinance):
        floor = effective_date_floor(ordinance)
        floors = {}
        for row in self.incoming:
            if row.effective_date is None:
                continue  # no explicit date: the floor rule does not apply (unchanged existing semantics)
            floors[str(row.relationship_id)] = None if floor is None else max(0, (floor - row.effective_date).days)
        states = {}
        for day in self.dates:
            for mpa_id, resolution in legal_selectors.legal_resolutions_for_mpas(self.mpa_ids, as_of=day).items():
                current = resolution.get("current_ordinance_id")
                states[f"{day.isoformat()}|mpa|{mpa_id}"] = [resolution["state"], str(current) if current else None]
            effects = legal_selectors.legal_effects_for_ordinances(self.effect_ids, as_of=day)
            for ordinance_id in self.effect_ids:
                effect = effects.get(str(ordinance_id))
                states[f"{day.isoformat()}|ordinance|{ordinance_id}"] = [effect["state"] if effect else None, None]
        return {"floors": floors, "states": states}

    # --- evaluation ------------------------------------------------------------------------------------------------

    def _names(self):
        mpas = {str(pk): name for pk, name in Mpa.objects.filter(pk__in=self.mpa_ids).values_list("pk", "name")}
        ids = set(self.effect_ids) | {row.source_ordinance_id for row in self.incoming}
        for state in [*self.before["states"].values(), *self.after["states"].values()]:
            if state[1]:
                ids.add(state[1])
        numbers = {str(pk): number for pk, number in Ordinance.objects.filter(pk__in=ids).values_list("pk", "ordinance_number")}
        return mpas, numbers

    def _evaluate(self, ordinance):
        self.after = self._measure(ordinance)
        mpas, numbers = self._names()
        by_id = {str(row.relationship_id): row for row in self.incoming}
        violations, impacts, floor_notes = [], [], []

        def relationship_label(row):
            return (
                f"{row.relationship_type} relationship from Ordinance {numbers.get(str(row.source_ordinance_id), '?')} "
                f"(effective {row.effective_date.isoformat()})"
            )

        for rid, gap_before in self.before["floors"].items():
            gap_after = self.after["floors"].get(rid)
            row = by_id[rid]
            entry = {
                "relationship_id": rid,
                "relationship_type": row.relationship_type,
                "source_ordinance_number": numbers.get(str(row.source_ordinance_id)),
                "effective_date": _iso(row.effective_date),
                "days_before_floor": {"before": gap_before, "after": gap_after},
            }
            if gap_after is None:
                if gap_before is not None:
                    # the target's floor is cleared: the chronology becomes unknown (not a violation; a material change)
                    impacts.append({**entry, "kind": "floor_unknown", "summary": f"The date floor for the {relationship_label(row)} becomes unknown."})
                continue
            if gap_after > 0 and (gap_before is None or gap_after > gap_before):
                # gap_before: None = unknown chronology before, 0 = valid before, > 0 = an existing (historical) violation
                status = "worsened" if gap_before else "introduced"
                violations.append({**entry, "kind": "effective_date_floor", "status": status,
                                   "summary": f"The {relationship_label(row)} would take effect before this ordinance's own date "
                                              f"({gap_after} day(s) early{'' if not gap_before else f', previously {gap_before}'})."})
            elif gap_before and gap_after < gap_before:
                floor_notes.append({**entry, "status": "resolved" if gap_after == 0 else "reduced"})
            elif gap_before:
                floor_notes.append({**entry, "status": "unchanged"})

        def scope_label(key):
            day, kind, ident = key.split("|")
            if kind == "mpa":
                return day, kind, ident, f"MPA {mpas.get(ident, ident)}"
            return day, kind, ident, f"Ordinance {numbers.get(ident, ident)}"

        def outcome(kind, state):
            if kind == "mpa":
                return state[0] if not state[1] else f"{state[0]} (Ordinance {numbers.get(state[1], state[1])})"
            return state[0] or "no recorded effect"

        for key in sorted(set(self.before["states"]) | set(self.after["states"])):
            before, after = self.before["states"].get(key), self.after["states"].get(key)
            if before == after:
                continue
            day, kind, ident, label = scope_label(key)
            item = {"as_of": day, "scope": kind, "id": ident,
                    "before": outcome(kind, before) if before else None, "after": outcome(kind, after) if after else None}
            if after and after[0] == "ambiguous" and (not before or before[0] != "ambiguous"):
                violations.append({**item, "kind": "ambiguous", "status": "introduced",
                                   "summary": f"{label} would have an ambiguous legal outcome as of {day}."})
            else:
                impacts.append({**item, "kind": "legal_standing",
                                "summary": f"{label} as of {day}: {item['before'] or 'none'} → {item['after'] or 'none'}."})

        if "effectivity_date" in self.changes and self.mpa_ids:
            old, new = self.changes["effectivity_date"]
            if (old is not None and old > self.today) != (new is not None and new > self.today):
                impacts.append({
                    "kind": "public_effectivity", "before": _iso(old), "after": _iso(new),
                    "summary": (
                        f"Ordinance {self.ordinance_number} "
                        f"{'becomes' if new is not None and new > self.today else 'is no longer'} not yet effective; public "
                        "ordinance information for its MPAs may change."
                    ),
                })
        return violations, impacts, floor_notes

    def fingerprint(self, impacts):
        canonical = {
            "ordinance_id": str(self.ordinance_id),
            "changes": {field: [_iso(before), _iso(after)] for field, (before, after) in sorted(self.changes.items())},
            "impacts": [{key: value for key, value in item.items() if key != "summary"} for item in impacts],
        }
        return hashlib.sha256(json.dumps(canonical, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:32]

    def finish(self, ordinance, *, confirmation=None):
        """Assess the written correction; raise (rolling the caller back) when refused or unconfirmed. Returns the audit summary."""
        violations, impacts, floor_notes = self._evaluate(ordinance)
        if violations:
            result = ValidationResult()
            result.add_error(
                CONFLICT_CODE,
                "This correction would make the recorded legal history inconsistent, so it cannot be saved: "
                + " ".join(item["summary"] for item in violations)
                + " Correct the date, or the legal relationship, so that the legal history stays consistent.",
                violations=violations,
            )
            raise LegalValidationError(result)
        token = self.fingerprint(impacts) if impacts else None
        if impacts and confirmation != token:
            result = ValidationResult()
            result.add_error(
                CONFIRMATION_CODE,
                "This correction changes calculated legal standing: "
                + " ".join(item["summary"] for item in impacts)
                + " Review the change and confirm it to save the correction.",
                confirmation=token,
                impacts=impacts,
                reassessed=confirmation is not None,
            )
            raise LegalValidationError(result)
        return {
            "changes": {field: [_iso(before), _iso(after)] for field, (before, after) in self.changes.items()},
            "assessed_dates": [day.isoformat() for day in self.dates],
            "legal_impacts": impacts,
            "historical_floor_findings": floor_notes,
            "confirmation": token,
        }
