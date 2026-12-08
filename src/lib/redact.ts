/**
 * Pixel effects on RGBA buffers (ImageData-compatible). No DOM required.
 * Strong settings are the default because weak blur or large-pixel mosaics
 * can sometimes be partially reversed or recognised.
 */

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export type Effect = 'blur' | 'pixelate' | 'solid';

export interface EffectOptions {
  effect: Effect;
  /** 1..10. Higher means more destructive. */
  strength: number;
  color?: [number, number, number];
}

/** Blur radius in pixels for a region, scaled to the region's size so faces of any size are covered. */
export function blurRadius(w: number, h: number, strength: number): number {
  const s = Math.min(10, Math.max(1, strength));
  return Math.max(2, Math.round((Math.min(w, h) * s) / 40));
}

/** Mosaic block size; also scaled to region size. Strength 10 -> ~4 blocks across the short side. */
export function pixelBlock(w: number, h: number, strength: number): number {
  const s = Math.min(10, Math.max(1, strength));
  return Math.max(2, Math.round((Math.min(w, h) * s) / 40));
}

export function applyEffect(px: Pixels, rect: { x: number; y: number; w: number; h: number }, opts: EffectOptions): void {
  if (rect.w <= 0 || rect.h <= 0) return;
  if (opts.effect === 'solid') fillRect(px, rect, opts.color ?? [17, 17, 17]);
  else if (opts.effect === 'pixelate') pixelate(px, rect, pixelBlock(rect.w, rect.h, opts.strength));
  else {
    // Mosaic first so fine detail is destroyed, then smooth it out.
    const r = blurRadius(rect.w, rect.h, opts.strength);
    pixelate(px, rect, Math.max(2, Math.round(r / 2)));
    for (let i = 0; i < 3; i++) boxBlur(px, rect, r);
  }
}

export function fillRect(px: Pixels, rect: { x: number; y: number; w: number; h: number }, [r, g, b]: [number, number, number]) {
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const i = (y * px.width + x) * 4;
      px.data[i] = r;
      px.data[i + 1] = g;
      px.data[i + 2] = b;
      px.data[i + 3] = 255;
    }
  }
}

export function pixelate(px: Pixels, rect: { x: number; y: number; w: number; h: number }, block: number) {
  const { data, width } = px;
  for (let by = rect.y; by < rect.y + rect.h; by += block) {
    for (let bx = rect.x; bx < rect.x + rect.w; bx += block) {
      const ex = Math.min(bx + block, rect.x + rect.w);
      const ey = Math.min(by + block, rect.y + rect.h);
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) {
        const i = (y * width + x) * 4;
        r += data[i]; g += data[i + 1]; b += data[i + 2]; a += data[i + 3]; n++;
      }
      r /= n; g /= n; b /= n; a /= n;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) {
        const i = (y * width + x) * 4;
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
      }
    }
  }
}

/** Separable box blur restricted to rect (edges clamp to the rect so outside pixels never leak in or change). */
export function boxBlur(px: Pixels, rect: { x: number; y: number; w: number; h: number }, radius: number) {
  const { data, width } = px;
  const { x: rx, y: ry, w, h } = rect;
  const tmp = new Float32Array(w * h * 4);
  const win = radius * 2 + 1;
  // horizontal
  for (let y = 0; y < h; y++) {
    const row = (ry + y) * width;
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += data[(row + rx + clamp(k, 0, w - 1)) * 4 + c];
      for (let x = 0; x < w; x++) {
        tmp[(y * w + x) * 4 + c] = sum / win;
        const add = clamp(x + radius + 1, 0, w - 1);
        const sub = clamp(x - radius, 0, w - 1);
        sum += data[(row + rx + add) * 4 + c] - data[(row + rx + sub) * 4 + c];
      }
    }
  }
  // vertical
  for (let x = 0; x < w; x++) {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += tmp[(clamp(k, 0, h - 1) * w + x) * 4 + c];
      for (let y = 0; y < h; y++) {
        data[((ry + y) * width + rx + x) * 4 + c] = sum / win;
        const add = clamp(y + radius + 1, 0, h - 1);
        const sub = clamp(y - radius, 0, h - 1);
        sum += tmp[(add * w + x) * 4 + c] - tmp[(sub * w + x) * 4 + c];
      }
    }
  }
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
