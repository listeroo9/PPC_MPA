export function hasDuplicateOrdinanceNumber(
  ordinances: ReadonlyArray<{ id?: string; number?: string }>,
  number: string,
  excludeId?: string,
): boolean {
  const normalizedNumber = number.trim().toLowerCase();
  if (!normalizedNumber) return false;

  return ordinances.some((ordinance) =>
    ordinance.id !== excludeId
    && (ordinance.number || "").trim().toLowerCase() === normalizedNumber,
  );
}
