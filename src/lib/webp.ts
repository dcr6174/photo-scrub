/** WebP (RIFF) chunk parser and metadata stripper. */

import { concat } from './jpeg';

export interface RiffChunk {
  fourcc: string;
  offset: number;
  /** Full chunk length including header and padding byte. */
  length: number;
  data: Uint8Array;
}

export const VP8X_ICC = 0x20;
export const VP8X_ALPHA = 0x10;
export const VP8X_EXIF = 0x08;
export const VP8X_XMP = 0x04;
export const VP8X_ANIM = 0x02;

const fourcc = (b: Uint8Array, p: number) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

export function isWebp(b: Uint8Array): boolean {
  return b.length >= 12 && fourcc(b, 0) === 'RIFF' && fourcc(b, 8) === 'WEBP';
}

export function parseWebp(b: Uint8Array): RiffChunk[] {
  if (!isWebp(b)) throw new Error('Not a WebP file');
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const riffEnd = Math.min(b.length, 8 + view.getUint32(4, true));
  const chunks: RiffChunk[] = [];
  let p = 12;
  while (p + 8 <= riffEnd) {
    const size = view.getUint32(p + 4, true);
    if (p + 8 + size > b.length) throw new Error('Corrupt WebP: chunk overruns file');
    const padded = size + (size & 1);
    chunks.push({ fourcc: fourcc(b, p), offset: p, length: Math.min(8 + padded, b.length - p), data: b.subarray(p + 8, p + 8 + size) });
    p += 8 + padded;
  }
  return chunks;
}

export interface WebpStripOptions {
  keepIcc?: boolean;
}

export function stripWebp(input: Uint8Array, opts: WebpStripOptions = {}) {
  const keepIcc = opts.keepIcc ?? true;
  const removed: string[] = [];
  const kept: string[] = [];
  const parts: Uint8Array[] = [];
  let vp8xIndex = -1;
  for (const c of parseWebp(input)) {
    const id = c.fourcc;
    const drop = id === 'EXIF' || id === 'XMP ' || (id === 'ICCP' && !keepIcc) || (!isKnownImageChunk(id) && id !== 'ICCP');
    if (drop) {
      removed.push(id.trim());
      continue;
    }
    if (id === 'VP8X') vp8xIndex = parts.length;
    if (id === 'ICCP') kept.push('ICCP');
    let bytes: Uint8Array = input.slice(c.offset, c.offset + c.length);
    if (bytes.length & 1) bytes = concat([bytes, new Uint8Array(1)]);
    parts.push(bytes);
  }
  if (vp8xIndex >= 0) {
    const vp8x = parts[vp8xIndex];
    let flags = vp8x[8] & ~(VP8X_EXIF | VP8X_XMP);
    if (!keepIcc) flags &= ~VP8X_ICC;
    vp8x[8] = flags;
  }
  const body = concat(parts);
  const out = new Uint8Array(12 + body.length);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  new DataView(out.buffer).setUint32(4, 4 + body.length, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8);
  out.set(body, 12);
  return { bytes: out, removed, kept };
}

function isKnownImageChunk(id: string): boolean {
  return id === 'VP8 ' || id === 'VP8L' || id === 'VP8X' || id === 'ALPH' || id === 'ANIM' || id === 'ANMF';
}

export function webpFlags(chunks: RiffChunk[]): number | null {
  const x = chunks.find((c) => c.fourcc === 'VP8X');
  return x ? x.data[0] : null;
}

export function webpSize(chunks: RiffChunk[]): { width: number; height: number } | null {
  const x = chunks.find((c) => c.fourcc === 'VP8X');
  if (x && x.data.length >= 10) {
    const d = x.data;
    return { width: 1 + (d[4] | (d[5] << 8) | (d[6] << 16)), height: 1 + (d[7] | (d[8] << 8) | (d[9] << 16)) };
  }
  const l = chunks.find((c) => c.fourcc === 'VP8L');
  if (l && l.data.length >= 5) {
    const d = l.data;
    const bits = d[1] | (d[2] << 8) | (d[3] << 16) | (d[4] << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  const v = chunks.find((c) => c.fourcc === 'VP8 ');
  if (v && v.data.length >= 10) {
    const d = v.data;
    return { width: (d[6] | (d[7] << 8)) & 0x3fff, height: (d[8] | (d[9] << 8)) & 0x3fff };
  }
  return null;
}
