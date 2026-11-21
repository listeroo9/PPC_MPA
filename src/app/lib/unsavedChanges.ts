/**
 * Whether a form's current values differ from the values it was opened with, for the "discard unsaved changes?" guard.
 * Text is compared trimmed (the dialogs trim on save, so whitespace-only edits change nothing), and `numericFields` are compared as numbers
 * ("10.25" and "10.2500" are the same declared area). Clearing a field is a change; opening, focusing or re-rendering is not.
 */
export function formDiffers<T extends object>(current: T, initial: T, numericFields: ReadonlyArray<keyof T> = []): boolean {
  return (Object.keys(initial) as Array<keyof T>).some((key) => {
    const now = String((current as Record<keyof T, unknown>)[key] ?? "").trim();
    const before = String((initial as Record<keyof T, unknown>)[key] ?? "").trim();
    if (now === before) return false;
    if (numericFields.includes(key) && now !== "" && before !== "") {
      const a = Number(now);
      const b = Number(before);
      if (Number.isFinite(a) && Number.isFinite(b)) return a !== b;
    }
    return true;
  });
}
