import type {
  LegalResolutionState,
  MpaLegalStanding,
  OrdinanceLegalEffect,
  OrdinanceLegalEffectItem,
  OrdinanceLegalEffectState,
  OrdinanceSummary,
} from "../api/ordinances.ts";

/**
 * Presentation helpers for the four separate legal facts about an ordinance:
 *   1. the RECORDED legal status stored on the row (`legalStatus`, never maintained from relationships),
 *   2. the derived LEGAL EFFECT of recorded amend/replace/repeal relationships (`legalEffect`, as of a date),
 *   3. each linked MPA's STANDING from the MPA legal resolver (`mpaLegalStanding`),
 *   4. the administrative LIFECYCLE status (active or retired).
 * Nothing here merges them or decides legal outcomes; the backend derives and these helpers only describe.
 */

export type LegalEffectTone = "neutral" | "warning" | "danger" | "muted" | "info";

export const LEGAL_EFFECT_LABEL: Record<OrdinanceLegalEffectState, string> = {
  no_effect: "No legal event recorded",
  amended: "Amended",
  replaced: "Replaced",
  repealed: "Repealed",
  ambiguous: "Ambiguous",
};

/** Short suffix for list badges so a relationship effect is never read as a universal status. Empty when it applies everywhere. */
export function legalEffectScopeSuffix(effect: Pick<OrdinanceLegalEffect, "state" | "mpaScope">): string {
  if (effect.state === "no_effect" || effect.state === "ambiguous") return "";
  switch (effect.mpaScope) {
    case "some_linked_mpas": return " in some of its MPAs";
    case "no_linked_mpa": return " but not through its linked MPAs";
    case "unlinked": return " (no MPA linked)";
    default: return "";
  }
}

/** Badge text: the relationship effect (not the ordinance's status) plus where it applies. */
export function legalEffectBadgeText(effect: Pick<OrdinanceLegalEffect, "state" | "mpaScope">): string {
  return `Relationship effect: ${LEGAL_EFFECT_LABEL[effect.state]}${legalEffectScopeSuffix(effect)}`;
}

/** One sentence explaining why the effect and an MPA's standing can differ. Only for effects that act on the ordinance. */
export function legalEffectMpaNote(effect: Pick<OrdinanceLegalEffect, "state">): string | null {
  if (effect.state !== "amended" && effect.state !== "replaced" && effect.state !== "repealed") return null;
  return "This effect comes from recorded relationships between ordinances. Whether it applies in a given MPA depends on which of those ordinances are linked to that MPA; see the standing in each linked MPA.";
}

export function legalEffectTone(state: OrdinanceLegalEffectState): LegalEffectTone {
  switch (state) {
    case "amended": return "warning";
    case "replaced": return "muted";
    case "repealed": return "danger";
    case "ambiguous": return "info";
    default: return "neutral";
  }
}

const AMBIGUITY_TEXT: Record<string, string> = {
  conflicting_terminal_relationships: "More than one effective replacement or repeal is recorded for this ordinance, so its effect cannot be determined.",
  effect_relationship_cycle: "Its amend, replace and repeal relationships form a cycle, so its effect cannot be determined.",
};

const PAST_VERB = { amends: "Amended", replaces: "Replaced", repeals: "Repealed" } as const;
const NOUN = { amends: "amendment", replaces: "replacement", repeals: "repeal" } as const;
const PRESENT_VERB = { amends: "Amends", replaces: "Replaces", repeals: "Repeals" } as const;

type EffectType = keyof typeof PAST_VERB;

const isEffectType = (value: string): value is EffectType => value in PAST_VERB;

function ordinanceName(item: OrdinanceLegalEffectItem): string {
  return `Ordinance ${item.otherOrdinance.number}`;
}

function onDate(item: OrdinanceLegalEffectItem): string {
  return item.effectiveDate ? ` (effective ${item.effectiveDate})` : " (no effective date recorded; treated as already effective)";
}

/** Statements about relationships already in effect that act ON this ordinance, plus an ambiguity or "none" statement. */
export function legalEffectLines(effect: OrdinanceLegalEffect): string[] {
  if (effect.state === "ambiguous") {
    return [AMBIGUITY_TEXT[effect.ambiguityReason ?? ""] ?? "Its recorded legal relationships do not give a single outcome."];
  }
  const incoming = effect.effects.filter((item) => item.direction === "incoming" && item.status === "effective" && isEffectType(item.type));
  if (incoming.length === 0) {
    return ["No effective amendment, replacement or repeal is recorded. This does not by itself confirm that the ordinance is in force."];
  }
  return incoming.map((item) => `${PAST_VERB[item.type as EffectType]} by ${ordinanceName(item)}${onDate(item)}.`);
}

/** Future-dated relationships acting on this ordinance; they change nothing until their effective date. */
export function scheduledEffectLines(effect: OrdinanceLegalEffect): string[] {
  return effect.effects
    .filter((item) => item.direction === "incoming" && item.status === "scheduled" && isEffectType(item.type))
    .map((item) => `Scheduled ${NOUN[item.type as EffectType]} by ${ordinanceName(item)}, taking effect ${item.effectiveDate ?? "on an unrecorded date"}.`);
}

/** What this ordinance itself does to others (informational; it never changes this ordinance's own effect). */
export function outgoingEffectLines(effect: OrdinanceLegalEffect): string[] {
  return effect.effects
    .filter((item) => item.direction === "outgoing" && isEffectType(item.type))
    .map((item) => `${PRESENT_VERB[item.type as EffectType]} ${ordinanceName(item)}${onDate(item)}${item.status === "scheduled" ? ", not yet in effect" : ""}.`);
}

/** Shown when the stored recorded status disagrees with the relationships. The recorded value is kept for audit, never rewritten. */
export function recordedStatusNotice(effect: OrdinanceLegalEffect | undefined, recordedStatus: string): string | null {
  if (!effect || effect.recordedStatusConsistent !== false) return null;
  return `The recorded status "${recordedStatus}" does not match its recorded legal relationships (${LEGAL_EFFECT_LABEL[effect.state].toLowerCase()}). The recorded value is kept unchanged for audit.`;
}

const STANDING_LABEL: Record<LegalResolutionState, string> = {
  current: "Current",
  amended: "Current, as amended",
  ambiguous: "Ambiguous",
  repealed: "Repealed; no successor identified",
  replaced: "Replaced; no current successor identified",
  none: "No active ordinance recorded",
};

export function mpaStandingLabel(state: LegalResolutionState): string {
  return STANDING_LABEL[state];
}

/** One sentence: what this MPA's resolver result means for THIS ordinance. */
export function mpaStandingSummary(row: MpaLegalStanding): string {
  const scheduled = row.scheduledCount > 0 ? ` ${row.scheduledCount} scheduled change${row.scheduledCount === 1 ? "" : "s"} not yet in effect.` : "";
  if (row.state === "ambiguous") return `The legal state for this MPA is ambiguous.${scheduled}`;
  if (row.isCurrentOrdinance) {
    return `This is the current ordinance for this MPA${row.state === "amended" ? ", as amended" : ""}.${scheduled}`;
  }
  if (row.currentOrdinance) {
    return `Ordinance ${row.currentOrdinance.number} is the current ordinance for this MPA.${scheduled}`;
  }
  return `${STANDING_LABEL[row.state]} for this MPA.${scheduled}`;
}

export interface LegalEffectCounts {
  amended: number;
  replaced: number;
  repealed: number;
  ambiguous: number;
  noEffect: number;
  scheduled: number;
  /** Ordinances whose recorded status disagrees with the derived effect. */
  recordedMismatch: number;
  /** Ordinances the server sent no derived effect for. */
  unknown: number;
}

export function legalEffectCounts(ordinances: ReadonlyArray<Pick<OrdinanceSummary, "legalEffect">>): LegalEffectCounts {
  const totals: LegalEffectCounts = { amended: 0, replaced: 0, repealed: 0, ambiguous: 0, noEffect: 0, scheduled: 0, recordedMismatch: 0, unknown: 0 };
  for (const ordinance of ordinances) {
    const effect = ordinance.legalEffect;
    if (!effect) { totals.unknown += 1; continue; }
    if (effect.state === "no_effect") totals.noEffect += 1;
    else totals[effect.state] += 1;
    if (effect.scheduledIncomingCount > 0) totals.scheduled += 1;
    if (effect.recordedStatusConsistent === false) totals.recordedMismatch += 1;
  }
  return totals;
}
