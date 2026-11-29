import { api } from "./client.ts";
import { ApiError } from "./errors.ts";

export const PUBLIC_ORDINANCE_STATES = ["current", "amended", "none", "repealed", "replaced", "not_yet_effective", "undetermined", "not_disclosed"] as const;
export type PublicOrdinanceState = typeof PUBLIC_ORDINANCE_STATES[number];

export const PUBLIC_RULE_TYPES = ["permitted", "prohibited", "conditional", "exception", "penalty"] as const;
export type PublicRuleType = typeof PUBLIC_RULE_TYPES[number];

export interface PublicOrdinanceRule {
  id: string;
  type: PublicRuleType;
  label: string | null;
  description: string;
  iconKey: string | null;
  scopeType: "entire_mpa" | "component";
  componentId: string | null;
  componentName: string | null;
  penaltyAmount: string | null;
  penaltyCurrency: string | null;
}

export interface PublicOrdinanceInstrument {
  number: string;
  title: string;
  issuingBody: string;
  legalStatus: string;
  dateEnacted: string | null;
  effectivityDate: string | null;
  dates: { role: string; date: string }[];
  rules: PublicOrdinanceRule[];
}

export interface PublicMpaOrdinance {
  state: PublicOrdinanceState;
  ordinance: PublicOrdinanceInstrument | null;
  amendment: PublicOrdinanceInstrument | null;
}

function invalid(): never {
  throw new ApiError("The server returned an invalid public ordinance response.", { code: "INVALID_PUBLIC_ORDINANCE" });
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
}
const text = (value: unknown): string => typeof value === "string" ? value : invalid();
const optionalText = (value: unknown): string | null => value === null ? null : text(value);
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : invalid();
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  return allowed.find((item) => item === value) ?? invalid();
}

function mapRule(value: unknown): PublicOrdinanceRule {
  const dto = record(value);
  const scopeType = oneOf(dto.scope_type, ["entire_mpa", "component"] as const);
  const componentId = optionalText(dto.component_id);
  if ((scopeType === "component") !== (componentId !== null)) invalid();
  return {
    id: text(dto.id),
    type: oneOf(dto.type, PUBLIC_RULE_TYPES),
    label: optionalText(dto.label),
    description: text(dto.description),
    iconKey: optionalText(dto.icon_key),
    scopeType,
    componentId,
    componentName: optionalText(dto.component_name),
    penaltyAmount: optionalText(dto.penalty_amount),
    penaltyCurrency: optionalText(dto.penalty_currency),
  };
}

function mapInstrument(value: unknown): PublicOrdinanceInstrument | null {
  if (value === null) return null;
  const dto = record(value);
  return {
    number: text(dto.number),
    title: text(dto.title),
    issuingBody: text(dto.issuing_body),
    legalStatus: text(dto.legal_status),
    dateEnacted: optionalText(dto.date_enacted),
    effectivityDate: optionalText(dto.effectivity_date),
    dates: list(dto.dates).map((item) => {
      const entry = record(item);
      return { role: text(entry.role), date: text(entry.date) };
    }),
    rules: list(dto.rules).map(mapRule),
  };
}

export function mapPublicMpaOrdinance(value: unknown): PublicMpaOrdinance {
  const dto = record(value);
  const state = oneOf(dto.state, PUBLIC_ORDINANCE_STATES);
  const ordinance = mapInstrument(dto.ordinance);
  const amendment = mapInstrument(dto.amendment);
  if ((state === "current" || state === "amended" || state === "not_yet_effective") !== (ordinance !== null)) invalid();
  if ((state === "amended") !== (amendment !== null)) invalid();
  return { state, ordinance, amendment };
}

/** Public legal information of one published MPA. Anonymous: never sends the session token. */
export async function getPublicMpaOrdinance(mpaId: string, signal?: AbortSignal): Promise<PublicMpaOrdinance> {
  return mapPublicMpaOrdinance(await api.get<unknown>(`/public/mpas/${encodeURIComponent(mpaId)}/ordinance/`, { authenticated: false, signal }));
}
