/**
 * Icon keys stored on ordinance rules. `custom:<uuid>` refers to a library icon; everything else is a bundled file name (optionally with
 * the `bundled:` prefix) or legacy text. Keys are identifiers: they are never shown to people (see `iconKeyFallbackLabel`).
 */
const CUSTOM_KEY = /^custom:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function customIconId(iconKey?: string | null): string | null {
  return CUSTOM_KEY.exec(iconKey?.trim() ?? "")?.[1] ?? null;
}

export function bundledIconFile(iconKey?: string | null): string | null {
  const key = iconKey?.trim().replace(/^bundled:/, "") ?? "";
  return /^[a-z0-9_-]+\.png$/i.test(key) ? key : null;
}

export function bundledIconName(fileName: string): string {
  return fileName.replace(/\.png$/i, "").split("_").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

/** A human label for a key when the library entry is not at hand. Never the key itself. */
export function iconKeyFallbackLabel(iconKey?: string | null): string {
  if (!iconKey?.trim()) return "No icon";
  if (customIconId(iconKey)) return "Custom icon";
  const file = bundledIconFile(iconKey);
  return file ? bundledIconName(file) : "Unrecognized icon";
}
