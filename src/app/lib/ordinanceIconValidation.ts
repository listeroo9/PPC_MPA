export type OrdinanceIconCategory = "allowed" | "prohibited";

/** Source file the user may choose. The server never sees it: the browser converts it to a small PNG first (lib/iconImage.ts). */
export const MAX_ORDINANCE_ICON_BYTES = 5 * 1024 * 1024;
export const MAX_ICON_SOURCE_SIDE = 4096;
/** What is uploaded; the server enforces the same limits independently. */
export const MAX_ICON_UPLOAD_BYTES = 300 * 1024;
export const MAX_ICON_SIDE = 256;
export const ICON_NAME_MAX_LENGTH = 80;
export const ICON_SOURCE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export function validateOrdinanceIconImage(file: Pick<File, "type" | "size">): string | undefined {
  if (!(ICON_SOURCE_TYPES as readonly string[]).includes(file.type)) return "Choose a PNG, JPEG, or WebP image.";
  if (file.size > MAX_ORDINANCE_ICON_BYTES) return "Icon images must be 5 MB or smaller.";
  if (file.size === 0) return "Choose a non-empty image file.";
  return undefined;
}

export function validateOrdinanceIconEditor(input: {
  category: OrdinanceIconCategory | "";
  name: string;
  file: Pick<File, "type" | "size"> | null;
  hasExistingImage: boolean;
}): string | undefined {
  if (!input.category) return "Select an icon category.";
  if (!input.name.trim()) return "Icon name is required.";
  if (input.file) return validateOrdinanceIconImage(input.file);
  if (!input.hasExistingImage) return "Choose a valid icon image.";
  return undefined;
}
