/** Rectangle math for the redaction editor. All boxes are in image pixels. */

export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Where it came from: drawn by hand or suggested by the detector. */
  source: 'manual' | 'detected';
}

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move';

let counter = 0;
export const newId = () => `b${Date.now().toString(36)}${(counter++).toString(36)}`;

/** Build a box from two corner points (any drag direction), clamped to the image. */
export function fromPoints(x1: number, y1: number, x2: number, y2: number, W: number, H: number): Omit<Box, 'id' | 'source'> {
  const x = Math.max(0, Math.min(x1, x2));
  const y = Math.max(0, Math.min(y1, y2));
  const r = Math.min(W, Math.max(x1, x2));
  const b = Math.min(H, Math.max(y1, y2));
  return { x, y, w: Math.max(0, r - x), h: Math.max(0, b - y) };
}

/** Keep a box inside the image without changing its size if possible. */
export function clampBox<T extends { x: number; y: number; w: number; h: number }>(box: T, W: number, H: number): T {
  const w = Math.min(Math.max(1, box.w), W);
  const h = Math.min(Math.max(1, box.h), H);
  const x = Math.min(Math.max(0, box.x), W - w);
  const y = Math.min(Math.max(0, box.y), H - h);
  return { ...box, x, y, w, h };
}

/** Scale a box between coordinate spaces (e.g. screen <-> image pixels). */
export function scaleBox<T extends { x: number; y: number; w: number; h: number }>(box: T, sx: number, sy = sx): T {
  return { ...box, x: box.x * sx, y: box.y * sy, w: box.w * sx, h: box.h * sy };
}

/** Grow a box by a fraction on every side (detections are tight; faces need margin). */
export function padBox<T extends { x: number; y: number; w: number; h: number }>(box: T, frac: number, W: number, H: number): T {
  const dx = box.w * frac;
  const dy = box.h * frac;
  const x = Math.max(0, box.x - dx);
  const y = Math.max(0, box.y - dy);
  return { ...box, x, y, w: Math.min(W, box.x + box.w + dx) - x, h: Math.min(H, box.y + box.h + dy) - y };
}

/** Which handle (if any) is under point (px, py)? tol is in the same units as the box. */
export function hitTest(box: Box, px: number, py: number, tol: number): Handle | null {
  const { x, y, w, h } = box;
  const near = (a: number, b: number) => Math.abs(a - b) <= tol;
  const inX = px >= x - tol && px <= x + w + tol;
  const inY = py >= y - tol && py <= y + h + tol;
  if (!inX || !inY) return null;
  const l = near(px, x), r = near(px, x + w), t = near(py, y), b = near(py, y + h);
  if (t && l) return 'nw';
  if (t && r) return 'ne';
  if (b && l) return 'sw';
  if (b && r) return 'se';
  if (t) return 'n';
  if (b) return 's';
  if (l) return 'w';
  if (r) return 'e';
  if (px >= x && px <= x + w && py >= y && py <= y + h) return 'move';
  return null;
}

/** Apply a drag of (dx, dy) on a handle. Keeps a minimum size and stays inside the image. */
export function dragBox(start: Box, handle: Handle, dx: number, dy: number, W: number, H: number, min = 8): Box {
  if (handle === 'move') return clampBox({ ...start, x: start.x + dx, y: start.y + dy }, W, H);
  let l = start.x, t = start.y, r = start.x + start.w, b = start.y + start.h;
  if (handle.includes('w')) l = Math.min(Math.max(0, l + dx), r - min);
  if (handle.includes('e')) r = Math.max(Math.min(W, r + dx), l + min);
  if (handle.includes('n')) t = Math.min(Math.max(0, t + dy), b - min);
  if (handle.includes('s')) b = Math.max(Math.min(H, b + dy), t + min);
  return { ...start, x: l, y: t, w: r - l, h: b - t };
}

/** Intersection-over-union, used to avoid adding duplicate detections. */
export function iou(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Integer pixel rectangle for canvas operations. */
export function toPixelRect(box: { x: number; y: number; w: number; h: number }, W: number, H: number) {
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const r = Math.min(W, Math.ceil(box.x + box.w));
  const b = Math.min(H, Math.ceil(box.y + box.h));
  return { x, y, w: Math.max(0, r - x), h: Math.max(0, b - y) };
}
