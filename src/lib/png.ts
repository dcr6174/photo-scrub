/** PNG chunk parser and metadata stripper. */

import { concat } from './jpeg';

export const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export interface PngChunk {
  type: string;
  offset: number;
  /** Full chunk bytes: length + type + data + crc. */
  length: number;
  data: Uint8Array;
}

export function isPng(b: Uint8Array): boolean {
  return b.length >= 8 && PNG_SIG.every((v, i) => b[i] === v);
}

export function parsePng(b: Uint8Array): PngChunk[] {
  if (!isPng(b)) throw new Error('Not a PNG file');
  const chunks: PngChunk[] = [];
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 8;
  while (p + 12 <= b.length) {
    const len = view.getUint32(p);
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (p + 12 + len > b.length) throw new Error(`Corrupt PNG: chunk ${type} overruns file`);
    chunks.push({ type, offset: p, length: 12 + len, data: b.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
    if (type === 'IEND') {
      if (len !== 0) throw new Error('Corrupt PNG: invalid IEND length');
      return chunks;
    }
  }
  throw new Error('Incomplete PNG: missing IEND chunk');
}

/** Chunks that describe how to display colours/size correctly; kept when keepColor is on. */
export const PNG_COLOR_CHUNKS = new Set(['iCCP', 'gAMA', 'sRGB', 'cHRM', 'pHYs', 'sBIT', 'cICP', 'mDCv', 'cLLi']);
/** Ancillary chunks that are part of the image itself (transparency, palette hints, animation). */
const PNG_IMAGE_CHUNKS = new Set(['tRNS', 'bKGD', 'hIST', 'sPLT', 'acTL', 'fcTL', 'fdAT']);

const isCritical = (type: string) => type.charCodeAt(0) >= 65 && type.charCodeAt(0) <= 90; // uppercase first letter

export interface PngStripOptions {
  /** Keep iCCP/gAMA/sRGB/cHRM/pHYs etc. Default true. */
  keepColor?: boolean;
}

export function stripPng(input: Uint8Array, opts: PngStripOptions = {}) {
  const keepColor = opts.keepColor ?? true;
  const parts: Uint8Array[] = [input.subarray(0, 8)];
  const removed: string[] = [];
  const kept: string[] = [];
  for (const c of parsePng(input)) {
    const keep = isCritical(c.type) || PNG_IMAGE_CHUNKS.has(c.type) || (keepColor && PNG_COLOR_CHUNKS.has(c.type));
    if (keep) {
      parts.push(input.subarray(c.offset, c.offset + c.length));
      if (!isCritical(c.type)) kept.push(c.type);
    } else {
      removed.push(c.type);
    }
  }
  return { bytes: concat(parts), removed, kept };
}

export interface PngText {
  keyword: string;
  text: string;
  type: string;
}

const latin1 = (d: Uint8Array) => Array.from(d, (c) => String.fromCharCode(c)).join('');

/** Read tEXt / iTXt / zTXt keywords (and uncompressed text values). */
export function pngTexts(chunks: PngChunk[]): PngText[] {
  const out: PngText[] = [];
  for (const c of chunks) {
    if (c.type !== 'tEXt' && c.type !== 'iTXt' && c.type !== 'zTXt') continue;
    const z = c.data.indexOf(0);
    if (z < 0) continue;
    const keyword = latin1(c.data.subarray(0, z));
    let text = '';
    if (c.type === 'tEXt') text = latin1(c.data.subarray(z + 1));
    else if (c.type === 'zTXt') text = '(compressed text)';
    else {
      const compressed = c.data[z + 1] === 1;
      let p = z + 3;
      const lang = c.data.indexOf(0, p);
      const trans = lang < 0 ? -1 : c.data.indexOf(0, lang + 1);
      p = trans < 0 ? c.data.length : trans + 1;
      text = compressed ? '(compressed text)' : new TextDecoder().decode(c.data.subarray(p));
    }
    out.push({ keyword, text, type: c.type });
  }
  return out;
}

export function pngSize(chunks: PngChunk[]): { width: number; height: number } | null {
  const ihdr = chunks.find((c) => c.type === 'IHDR');
  if (!ihdr || ihdr.data.length < 8) return null;
  const v = new DataView(ihdr.data.buffer, ihdr.data.byteOffset, 8);
  return { width: v.getUint32(0), height: v.getUint32(4) };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** True if every chunk's CRC matches. */
export function pngCrcOk(b: Uint8Array): boolean {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return parsePng(b).every((c) => {
    const body = b.subarray(c.offset + 4, c.offset + c.length - 4);
    return crc32(body) === view.getUint32(c.offset + c.length - 4);
  });
}
