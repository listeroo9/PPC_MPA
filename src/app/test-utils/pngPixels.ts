import { inflateSync } from "node:zlib";

/**
 * Minimal, dependency-free PNG reader for icon tests (8-bit RGB/RGBA, non-interlaced: what the icon generator emits and what
 * the source artwork uses). Returns RGBA pixels. Anything else throws, so a test can never silently analyse the wrong data.
 */
export interface PngImage {
  width: number;
  height: number;
  /** RGBA, row-major, 4 bytes per pixel. */
  rgba: Uint8Array;
}

const SIGNATURE = "89504e470d0a1a0a";

export function decodePng(bytes: Uint8Array): PngImage {
  const buffer = Buffer.from(bytes);
  if (buffer.subarray(0, 8).toString("hex") !== SIGNATURE) throw new Error("not a PNG");
  let position = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const data: Buffer[] = [];
  while (position < buffer.length) {
    const length = buffer.readUInt32BE(position);
    const type = buffer.toString("ascii", position + 4, position + 8);
    const chunk = buffer.subarray(position + 8, position + 8 + length);
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === "IDAT") {
      data.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    position += 12 + length;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG (bit depth ${bitDepth}, colour type ${colorType}, interlace ${interlace})`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(data));
  if (raw.length !== height * (stride + 1)) throw new Error("truncated PNG data");
  const rgba = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const current = new Uint8Array(stride);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? current[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const pa = Math.abs(estimate - left);
        const pb = Math.abs(estimate - up);
        const pc = Math.abs(estimate - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else if (filter !== 0) {
        throw new Error(`unknown PNG filter ${filter}`);
      }
      current[x] = value & 255;
    }
    for (let x = 0; x < width; x += 1) {
      const target = (y * width + x) * 4;
      const source = x * channels;
      rgba[target] = current[source];
      rgba[target + 1] = current[source + 1];
      rgba[target + 2] = current[source + 2];
      rgba[target + 3] = channels === 4 ? current[source + 3] : 255;
    }
    previous = current;
  }
  return { width, height, rgba };
}

export function pixelAt(image: PngImage, x: number, y: number): [number, number, number, number] {
  const index = (y * image.width + x) * 4;
  return [image.rgba[index], image.rgba[index + 1], image.rgba[index + 2], image.rgba[index + 3]];
}

/**
 * "Logo" pixels of the MPA artwork: the whale-and-wave mark is near-white/neutral grey, the background is saturated blue.
 * A pixel counts as logo when it is fully opaque, bright and low in saturation. Antialiased logo edges blend toward blue and fall
 * out, and so do the semi-transparent highlights on the rounded rim of the source tile (alpha ~205-230), which are not logo.
 */
export function isLogoPixel([r, g, b, a]: [number, number, number, number]): boolean {
  if (a < 250) return false;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const saturation = max === 0 ? 0 : (max - min) / max;
  return max >= 170 && saturation <= 0.15;
}

/** Farthest logo pixel from the image centre, as a fraction of the image width (the maskable safe zone is a 0.40 radius). */
export function logoExtent(image: PngImage): { radius: number; logoPixels: number } {
  let radius = 0;
  let logoPixels = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (!isLogoPixel(pixelAt(image, x, y))) continue;
      logoPixels += 1;
      radius = Math.max(radius, Math.hypot(x + 0.5 - image.width / 2, y + 0.5 - image.height / 2) / image.width);
    }
  }
  return { radius, logoPixels };
}

export function transparentPixelCount(image: PngImage): number {
  let count = 0;
  for (let index = 3; index < image.rgba.length; index += 4) if (image.rgba[index] < 255) count += 1;
  return count;
}
