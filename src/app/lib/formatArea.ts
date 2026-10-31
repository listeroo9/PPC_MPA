/**
 * Format MPA area values for consistent display.
 * Uses 3 decimal places for consistent hectare display.
 * Includes optional comma separators for large values.
 *
 * @param areaHectares - Area value in hectares
 * @returns Formatted hectares or "Unavailable" when no valid calculation exists
 *
 * @example
 * formatArea(389.97047290809036) // "389.970"
 * formatArea(12345.6789123)       // "12,345.679"
 * formatArea(0)                   // "0.000"
 */
export function formatArea(areaHectares: number): string {
  if (!Number.isFinite(areaHectares)) return "Unavailable";
  return areaHectares.toLocaleString("en-US", {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
}
