import { fitWithin, readImageHeader } from "./iconImageHeader.ts";
import { MAX_ICON_SIDE, MAX_ICON_SOURCE_SIDE, MAX_ICON_UPLOAD_BYTES, validateOrdinanceIconImage } from "./ordinanceIconValidation.ts";

/** A problem with the chosen image, worded for the person who chose it. */
export class IconImageError extends Error {}

export interface PreparedIconImage {
  blob: Blob;
  width: number;
  height: number;
}

/**
 * Converts a chosen PNG, JPEG or WebP into the PNG that is uploaded: fitted inside 256 x 256, aspect ratio and transparency kept. The
 * server repeats every check on what it receives and stores its own re-encoded copy.
 */
export async function prepareIconImage(file: File): Promise<PreparedIconImage> {
  const problem = validateOrdinanceIconImage(file);
  if (problem) throw new IconImageError(problem);
  const bytes = new Uint8Array(await file.arrayBuffer().catch(() => { throw new IconImageError("The image file could not be read. Choose it again."); }));
  const header = readImageHeader(bytes);
  if (!header || header.width < 1 || header.height < 1) throw new IconImageError("This file is not a valid PNG, JPEG, or WebP image.");
  if (header.animated) throw new IconImageError("Animated images are not supported. Choose a still image.");
  if (header.width > MAX_ICON_SOURCE_SIDE || header.height > MAX_ICON_SOURCE_SIDE) {
    throw new IconImageError(`Choose an image of at most ${MAX_ICON_SOURCE_SIDE} × ${MAX_ICON_SOURCE_SIDE} pixels.`);
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: header.type }));
  } catch {
    throw new IconImageError("The image could not be read. It may be damaged; choose another file.");
  }
  const canvas = document.createElement("canvas");
  try {
    const size = fitWithin(bitmap.width, bitmap.height, MAX_ICON_SIDE);
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new IconImageError("This browser could not prepare the image.");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const { data } = context.getImageData(0, 0, size.width, size.height);
    let visible = false;
    for (let at = 3; at < data.length && !visible; at += 4) visible = data[at] > 0;
    if (!visible) throw new IconImageError("The image is completely transparent. Choose another file.");
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob || blob.type !== "image/png") throw new IconImageError("This browser could not prepare the image.");
    if (blob.size > MAX_ICON_UPLOAD_BYTES) throw new IconImageError("The prepared icon is larger than 300 KB. Choose a simpler image.");
    return { blob, ...size };
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}
