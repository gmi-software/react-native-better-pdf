// Reads what the viewer drew from a device screenshot, without a stored
// baseline. Rendered page content (text, photos, scans) is full of sharp
// luminance steps between neighbouring pixels; the grey canvas, a blank page,
// a spinner or an error card have almost none. Measured on iOS: drawn pages
// 12–37% detail (scanned pages lowest), error card 1.9%, spinner 1.1%.

import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import type { App, Locator } from 'e2e';

interface Rgba {
  width: number;
  height: number;
  /** 4 bytes per pixel. */
  data: Uint8Array;
}

export interface Coverage {
  /** Share of sampled pixels with a sharp step to their right neighbour. */
  detail: number;
  /** Share of sampled pixels darker than mid-grey: text and drawings. */
  ink: number;
  /** Share of sampled pixels near white: page paper. */
  paper: number;
}

/**
 * Screenshots the screen and measures the inside of `region` (inset by 8% on
 * each side to stay clear of scroll indicators and the region's edge).
 */
export async function measure(
  app: App,
  region: Locator,
  label: string,
  /** Something centred on the screen, when `region` is not. */
  centred: Locator = region,
): Promise<Coverage> {
  const box = await region.boundingBox();
  const wide = centred === region ? box : await centred.boundingBox();
  if (box == null || wide == null) {
    throw new Error(`${label}: the region has no frame`);
  }
  const png = decodePng(readFileSync(await app.screenshot(label)));
  // boundingBox() is in points on iOS and pixels on Android; a centred region
  // gives the screen's width, which converts one into the other.
  const scale = png.width / (wide.x * 2 + wide.width);
  const inset = 0.08;
  const left = Math.round((box.x + box.width * inset) * scale);
  const right = Math.round((box.x + box.width * (1 - inset)) * scale);
  const top = Math.round((box.y + box.height * inset) * scale);
  const bottom = Math.round((box.y + box.height * (1 - inset)) * scale);
  return coverage(png, left, top, right, bottom);
}

/** Saturated colours the `annotations` fixture draws, one per kind or two. */
export const COLOURS = {
  red: (r: number, g: number, b: number) => r > 200 && g < 70 && b < 70,
  orange: (r: number, g: number, b: number) =>
    r > 220 && g > 110 && g < 180 && b < 60,
  yellow: (r: number, g: number, b: number) => r > 220 && g > 170 && b < 120,
  green: (r: number, g: number, b: number) => r < 80 && g > 110 && b < 80,
  blue: (r: number, g: number, b: number) => r < 70 && g < 70 && b > 170,
  purple: (r: number, g: number, b: number) =>
    r > 90 && r < 170 && g < 50 && b > 170,
} as const;
export type Colour = keyof typeof COLOURS;

/**
 * Screenshots the screen and counts, inside `region`, the pixels of each of
 * COLOURS (every pixel, no sampling: thin strokes count).
 */
export async function colourCounts(
  app: App,
  region: Locator,
  label: string,
  /** Something centred on the screen, when `region` is not. */
  centred: Locator = region,
): Promise<Record<Colour, number>> {
  const box = await region.boundingBox();
  const wide = centred === region ? box : await centred.boundingBox();
  if (box == null || wide == null) {
    throw new Error(`${label}: the region has no frame`);
  }
  const png = decodePng(readFileSync(await app.screenshot(label)));
  const scale = png.width / (wide.x * 2 + wide.width);
  const x0 = Math.max(0, Math.round(box.x * scale));
  const x1 = Math.min(png.width, Math.round((box.x + box.width) * scale));
  const y0 = Math.max(0, Math.round(box.y * scale));
  const y1 = Math.min(png.height, Math.round((box.y + box.height) * scale));
  const counts = Object.fromEntries(
    Object.keys(COLOURS).map((name) => [name, 0]),
  ) as Record<Colour, number>;
  const classes = Object.entries(COLOURS) as [
    Colour,
    (r: number, g: number, b: number) => boolean,
  ][];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * png.width + x) * 4;
      const r = png.data[i]!;
      const g = png.data[i + 1]!;
      const b = png.data[i + 2]!;
      for (const [name, matches] of classes) {
        if (matches(r, g, b)) counts[name]++;
      }
    }
  }
  return counts;
}

/** The example's canvas behind the pages (colors.canvas, #E4E4E7). */
const CANVAS = [0xe4, 0xe4, 0xe7] as const;

/**
 * The frame, in the units `boundingBox()` reports, of the page at the top of
 * `region`: down the region's centre to the first pixel that is not canvas
 * (the page's top edge), then out from there to the canvas on each side.
 */
export async function pageFrame(
  app: App,
  region: Locator,
  label: string,
): Promise<{ x: number; y: number; width: number }> {
  const box = await region.boundingBox();
  if (box == null) throw new Error(`${label}: the region has no frame`);
  const png = decodePng(readFileSync(await app.screenshot(label)));
  const scale = png.width / (box.x * 2 + box.width);
  const isCanvas = (x: number, y: number) => {
    const i = (y * png.width + x) * 4;
    return (
      Math.abs(png.data[i]! - CANVAS[0]) < 8 &&
      Math.abs(png.data[i + 1]! - CANVAS[1]) < 8 &&
      Math.abs(png.data[i + 2]! - CANVAS[2]) < 8
    );
  };
  const left = Math.round(box.x * scale);
  const right = Math.round((box.x + box.width) * scale) - 1;
  const centre = Math.round((box.x + box.width / 2) * scale);
  const bottom = Math.round((box.y + box.height) * scale);
  let top = Math.round(box.y * scale);
  while (top < bottom && isCanvas(centre, top)) top++;
  if (top >= bottom) throw new Error(`${label}: no page in the viewer`);
  // A few pixels into the page: below an edge's antialiasing.
  const row = Math.min(bottom - 1, top + Math.round(6 * scale));
  let start = centre;
  while (start > left && !isCanvas(start - 1, row)) start--;
  let end = centre;
  while (end < right && !isCanvas(end + 1, row)) end++;
  return { x: start / scale, y: top / scale, width: (end - start + 1) / scale };
}

function coverage(
  png: Rgba,
  left: number,
  top: number,
  right: number,
  bottom: number,
): Coverage {
  let ink = 0;
  let paper = 0;
  let detail = 0;
  let total = 0;
  const x0 = Math.max(0, left);
  const x1 = Math.min(png.width, right);
  const y0 = Math.max(0, top);
  const y1 = Math.min(png.height, bottom);
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const luma = lumaAt(png, x, y);
      if (luma < 128) ink++;
      else if (luma > 245) paper++;
      if (x + 2 < x1 && Math.abs(luma - lumaAt(png, x + 2, y)) > 24) detail++;
      total++;
    }
  }
  if (total === 0) throw new Error('the region is outside the screenshot');
  return { detail: detail / total, ink: ink / total, paper: paper / total };
}

function lumaAt(png: Rgba, x: number, y: number): number {
  const i = (y * png.width + x) * 4;
  return (
    0.299 * png.data[i]! + 0.587 * png.data[i + 1]! + 0.114 * png.data[i + 2]!
  );
}

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG (what devices write). */
export function decodePng(file: Buffer): Rgba {
  if (file.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (offset < file.length) {
    const length = file.readUInt32BE(offset);
    const type = file.toString('latin1', offset + 4, offset + 8);
    const body = file.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const bitDepth = body[8];
      colorType = body[9]!;
      if (
        bitDepth !== 8 ||
        (colorType !== 2 && colorType !== 6) ||
        body[12] !== 0
      ) {
        throw new Error(
          `unsupported PNG: bit depth ${bitDepth}, colour type ${colorType}, interlace ${body[12]}`,
        );
      }
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  const pixels = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const current = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? current[i - channels]! : 0;
      const b = previous[i]!;
      const c = i >= channels ? previous[i - channels]! : 0;
      let predictor = 0;
      if (filter === 1) predictor = a;
      else if (filter === 2) predictor = b;
      else if (filter === 3) predictor = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      current[i] = (line[i]! + predictor) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const out = (y * width + x) * 4;
      pixels[out] = current[x * channels]!;
      pixels[out + 1] = current[x * channels + 1]!;
      pixels[out + 2] = current[x * channels + 2]!;
      pixels[out + 3] = channels === 4 ? current[x * channels + 3]! : 255;
    }
    previous = current;
  }
  return { width, height, data: pixels };
}
