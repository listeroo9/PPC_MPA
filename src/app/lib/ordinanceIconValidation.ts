export type OrdinanceIconCategory = "allowed" | "prohibited";

export const MAX_ORDINANCE_ICON_BYTES = 5 * 1024 * 1024;
const supportedImageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export function validateOrdinanceIconImage(file: Pick<File, "type" | "size">): string | undefined {
  if (!supportedImageTypes.has(file.type)) return "Choose a PNG, JPEG, WebP, or GIF image.";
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
