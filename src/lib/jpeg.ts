/**
 * JPEG segment parser and lossless metadata stripper.
 *
 * The stripper rewrites the marker stream: it keeps every segment needed to
 * decode the image (DQT, DHT, SOFn, DRI, SOS and the entropy-coded data) byte
 * for byte and drops the ones that only carry metadata. Pixels are never
 * decoded or re-encoded, so there is no quality loss.
 */

export interface JpegSegment {
  marker: number;
  /** Offset of the 0xFF of the marker. */
  offset: number;
  /** Total byte length including marker (and, for SOS, the entropy-coded data after it). */
  length: number;
  /** Payload (after the 2-byte length field). Empty for standalone markers. */
  data: Uint8Array;
  /** For SOS: length of the header portion (marker + length + header); the rest is scan data. */
  headerLength?: number;
}

export interface JpegParse {
  segments: JpegSegment[];
  /** Offset just after EOI (or end of input if EOI missing). */
  end: number;
  /** Bytes after EOI (e.g. MPF secondary images, vendor trailers). */
  trailer: Uint8Array;
}

export const SOI = 0xd8;
export const EOI = 0xd9;
export const SOS = 0xda;
export const COM = 0xfe;

export function isJpeg(b: Uint8Array): boolean {
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

const standalone = (m: number) => m === SOI || m === EOI || (m >= 0xd0 && m <= 0xd7) || m === 0x01;

export function parseJpeg(b: Uint8Array): JpegParse {
  if (!isJpeg(b)) throw new Error('Not a JPEG file');
  const segments: JpegSegment[] = [{ marker: SOI, offset: 0, length: 2, data: new Uint8Array(0) }];
  let p = 2;
  while (p < b.length) {
    if (b[p] !== 0xff) throw new Error(`Corrupt JPEG: expected marker at ${p}`);
    // Skip fill bytes (0xFF 0xFF ...).
    let q = p;
    while (q < b.length && b[q] === 0xff) q++;
    if (q >= b.length) break;
    const marker = b[q];
    const start = q - 1;
    if (marker === EOI) {
      segments.push({ marker, offset: start, length: 2, data: new Uint8Array(0) });
      const end = start + 2;
      return { segments, end, trailer: b.slice(end) };
    }
    if (standalone(marker)) {
      segments.push({ marker, offset: start, length: 2, data: new Uint8Array(0) });
      p = q + 1;
      continue;
    }
    if (q + 3 > b.length) throw new Error('Corrupt JPEG: truncated segment header');
    const len = (b[q + 1] << 8) | b[q + 2];
    if (len < 2 || q + 1 + len > b.length) throw new Error(`Corrupt JPEG: bad length for marker 0x${marker.toString(16)}`);
    const data = b.subarray(q + 3, q + 1 + len);
    let segEnd = q + 1 + len;
    if (marker === SOS) {
      const headerLength = segEnd - start;
      // Scan entropy-coded data until a real marker (not stuffing 0xFF00, not RSTn).
      let s = segEnd;
      while (s < b.length) {
        if (b[s] === 0xff) {
          const n = b[s + 1];
          if (n === 0x00 || (n >= 0xd0 && n <= 0xd7) || n === 0xff) {
            s += n === 0xff ? 1 : 2;
            continue;
          }
          break;
        }
        s++;
      }
      segments.push({ marker, offset: start, length: s - start, data, headerLength });
      p = s;
      continue;
    }
    segments.push({ marker, offset: start, length: segEnd - start, data });
    p = segEnd;
  }
  return { segments, end: b.length, trailer: new Uint8Array(0) };
}

const ascii = (d: Uint8Array, n: number) => String.fromCharCode(...d.subarray(0, Math.min(n, d.length)));

/** Identify what an APPn/COM segment holds, for display and for strip decisions. */
export function segmentKind(seg: JpegSegment): string {
  const m = seg.marker;
  const d = seg.data;
  if (m === COM) return 'Comment';
  if (m === 0xe0) return ascii(d, 5) === 'JFIF\0' ? 'JFIF' : ascii(d, 5) === 'JFXX\0' ? 'JFXX thumbnail' : 'APP0';
  if (m === 0xe1) {
    if (ascii(d, 6) === 'Exif\0\0') return 'EXIF';
    if (ascii(d, 29).startsWith('http://ns.adobe.com/xap/1.0/')) return 'XMP';
    if (ascii(d, 35).startsWith('http://ns.adobe.com/xmp/extension/')) return 'XMP extension';
    return 'APP1';
  }
  if (m === 0xe2) {
    if (ascii(d, 12) === 'ICC_PROFILE\0') return 'ICC profile';
    if (ascii(d, 4) === 'MPF\0') return 'MPF (multi-picture)';
    return 'APP2';
  }
  if (m === 0xed) return ascii(d, 14) === 'Photoshop 3.0\0' ? 'IPTC / Photoshop' : 'APP13';
  if (m === 0xee) return ascii(d, 5) === 'Adobe' ? 'Adobe' : 'APP14';
  if (m >= 0xe0 && m <= 0xef) return `APP${m - 0xe0}`;
  return `0x${m.toString(16).toUpperCase()}`;
}

export interface JpegStripOptions {
  /** Keep ICC colour profile (APP2 ICC_PROFILE). Default true. */
  keepIcc?: boolean;
}

export interface StripResult {
  bytes: Uint8Array;
  removed: string[];
  kept: string[];
}

/**
 * Losslessly remove metadata from a JPEG.
 * Drops APP1–APP15 and COM (except ICC when asked, and the tiny Adobe APP14
 * colour-transform flag which decoders need for correct colours), keeps a
 * JFIF APP0 with any embedded thumbnail removed, and drops bytes after EOI.
 */
export function stripJpeg(input: Uint8Array, opts: JpegStripOptions = {}): StripResult {
  const keepIcc = opts.keepIcc ?? true;
  const { segments, trailer } = parseJpeg(input);
  const parts: Uint8Array[] = [];
  const removed: string[] = [];
  const kept: string[] = [];
  for (const seg of segments) {
    const m = seg.marker;
    const isApp = m >= 0xe0 && m <= 0xef;
    if (!isApp && m !== COM) {
      parts.push(input.subarray(seg.offset, seg.offset + seg.length));
      continue;
    }
    const kind = segmentKind(seg);
    if (kind === 'JFIF') {
      parts.push(cleanJfif(input.subarray(seg.offset, seg.offset + seg.length)));
      kept.push(kind);
    } else if (kind === 'Adobe') {
      parts.push(input.subarray(seg.offset, seg.offset + seg.length));
      kept.push(kind);
    } else if (kind === 'ICC profile' && keepIcc) {
      parts.push(input.subarray(seg.offset, seg.offset + seg.length));
      if (!kept.includes(kind)) kept.push(kind);
    } else {
      removed.push(kind);
    }
  }
  if (trailer.length) removed.push(`${trailer.length} bytes after end of image`);
  return { bytes: concat(parts), removed, kept };
}

/** Return a JFIF APP0 with no embedded thumbnail (Xthumbnail = Ythumbnail = 0). */
function cleanJfif(seg: Uint8Array): Uint8Array {
  // FF E0 len(2) 'JFIF\0'(5) ver(2) units(1) Xd(2) Yd(2) Xt(1) Yt(1) = 18 bytes
  if (seg.length < 18) return seg;
  if (seg[16] === 0 && seg[17] === 0 && seg.length === 18) return seg;
  const out = seg.slice(0, 18);
  out[2] = 0;
  out[3] = 16;
  out[16] = 0;
  out[17] = 0;
  return out;
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** The decode-relevant bytes of a JPEG (everything except APPn/COM/trailer), for equality checks. */
export function imageDataBytes(b: Uint8Array): Uint8Array {
  const { segments } = parseJpeg(b);
  return concat(
    segments
      .filter((s) => !(s.marker >= 0xe0 && s.marker <= 0xef) && s.marker !== COM)
      .map((s) => b.subarray(s.offset, s.offset + s.length)),
  );
}

/** Read pixel dimensions from the SOFn segment. */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  try {
    for (const s of parseJpeg(b).segments) {
      if (s.marker >= 0xc0 && s.marker <= 0xcf && s.marker !== 0xc4 && s.marker !== 0xc8 && s.marker !== 0xcc) {
        return { height: (s.data[1] << 8) | s.data[2], width: (s.data[3] << 8) | s.data[4] };
      }
    }
  } catch {
    /* fallthrough */
  }
  return null;
}
