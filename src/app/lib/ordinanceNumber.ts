/**
 * Presentation of an ordinance number as "Ordinance No. …". Some stored numbers already carry that prefix (for example
 * "Ordinance No. 340"); the prefix is then not added again. The stored value is never changed, normalised or stripped.
 */
const EXISTING_PREFIX = /^\s*(?:(?:city\s+|municipal\s+|provincial\s+)?ordinance|ord\.?)\s*(?:no\.?|number|#)\s*/i;
const BARE_NUMBER_PREFIX = /^\s*(?:no\.?|number|#)\s*\S/i;

export function ordinanceNumberLabel(number: string | null | undefined): string {
  const value = (number ?? "").trim();
  if (!value) return "Unnumbered ordinance";
  if (EXISTING_PREFIX.test(value)) return value;
  if (BARE_NUMBER_PREFIX.test(value)) return `Ordinance ${value}`;
  return `Ordinance No. ${value}`;
}
