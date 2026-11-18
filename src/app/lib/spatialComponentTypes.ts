export const SUPPORTED_SPATIAL_COMPONENT_TYPES = [
  "reserve",
  "sanctuary",
  "fish-sanctuary",
  "zone",
  "reef",
  "island",
  "buffer",
] as const;

const SPATIAL_COMPONENT_TYPE_LABELS: Record<typeof SUPPORTED_SPATIAL_COMPONENT_TYPES[number], string> = {
  reserve: "Reserve",
  sanctuary: "Marine Sanctuary",
  "fish-sanctuary": "Fish Sanctuary",
  zone: "Zone",
  reef: "Reef",
  island: "Island",
  buffer: "Buffer Zone",
};

export function spatialComponentTypeLabel(value: string): string {
  if (value in SPATIAL_COMPONENT_TYPE_LABELS) {
    return SPATIAL_COMPONENT_TYPE_LABELS[value as keyof typeof SPATIAL_COMPONENT_TYPE_LABELS];
  }
  return value.replace(/[-_]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
