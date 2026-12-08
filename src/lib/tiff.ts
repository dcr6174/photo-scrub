/**
 * Minimal TIFF/EXIF reader. Walks IFD0, the Exif sub-IFD, the GPS IFD and
 * IFD1 (thumbnail) and returns raw tag values. No DOM, no dependencies.
 */

export type TagValue = string | number | number[] | Uint8Array;

export interface Ifd {
  [tag: number]: TagValue;
}

export interface TiffData {
  littleEndian: boolean;
  ifd0: Ifd;
  exif: Ifd;
  gps: Ifd;
  ifd1: Ifd;
  /** Embedded thumbnail (JPEG bytes) from IFD1, if any. */
  thumbnail?: Uint8Array;
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

export function parseTiff(buf: Uint8Array): TiffData | null {
  if (buf.length < 8) return null;
  const le = buf[0] === 0x49 && buf[1] === 0x49;
  const be = buf[0] === 0x4d && buf[1] === 0x4d;
  if (!le && !be) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getUint16(2, le) !== 42) return null;

  const u16 = (o: number) => view.getUint16(o, le);
  const u32 = (o: number) => view.getUint32(o, le);
  const seen = new Set<number>();

  function readIfd(offset: number): { ifd: Ifd; next: number } {
    const ifd: Ifd = {};
    if (offset <= 0 || offset + 2 > buf.length || seen.has(offset)) return { ifd, next: 0 };
    seen.add(offset);
    const count = u16(offset);
    if (count > 1000) return { ifd, next: 0 };
    for (let i = 0; i < count; i++) {
      const e = offset + 2 + i * 12;
      if (e + 12 > buf.length) break;
      const tag = u16(e);
      const type = u16(e + 2);
      const n = u32(e + 4);
      const size = (TYPE_SIZE[type] ?? 0) * n;
      if (!size || size > buf.length) continue;
      const at = size <= 4 ? e + 8 : u32(e + 8);
      if (at + size > buf.length) continue;
      ifd[tag] = readValue(type, n, at);
    }
    const nextPos = offset + 2 + count * 12;
    const next = nextPos + 4 <= buf.length ? u32(nextPos) : 0;
    return { ifd, next };
  }

  function readValue(type: number, n: number, at: number): TagValue {
    switch (type) {
      case 2: {
        let end = at;
        while (end < at + n && buf[end] !== 0) end++;
        return new TextDecoder().decode(buf.subarray(at, end)).trim();
      }
      case 3:
      case 8: {
        const out: number[] = [];
        for (let i = 0; i < n; i++) out.push(type === 3 ? u16(at + i * 2) : view.getInt16(at + i * 2, le));
        return n === 1 ? out[0] : out;
      }
      case 4:
      case 9: {
        const out: number[] = [];
        for (let i = 0; i < n; i++) out.push(type === 4 ? u32(at + i * 4) : view.getInt32(at + i * 4, le));
        return n === 1 ? out[0] : out;
      }
      case 5:
      case 10: {
        const out: number[] = [];
        for (let i = 0; i < n; i++) {
          const num = type === 5 ? u32(at + i * 8) : view.getInt32(at + i * 8, le);
          const den = type === 5 ? u32(at + i * 8 + 4) : view.getInt32(at + i * 8 + 4, le);
          out.push(den === 0 ? 0 : num / den);
        }
        return n === 1 ? out[0] : out;
      }
      default:
        return buf.slice(at, at + n * (TYPE_SIZE[type] ?? 1));
    }
  }

  const first = readIfd(u32(4));
  const ifd0 = first.ifd;
  const exif = typeof ifd0[0x8769] === 'number' ? readIfd(ifd0[0x8769] as number).ifd : {};
  const gps = typeof ifd0[0x8825] === 'number' ? readIfd(ifd0[0x8825] as number).ifd : {};
  const ifd1 = first.next ? readIfd(first.next).ifd : {};

  let thumbnail: Uint8Array | undefined;
  const tOff = ifd1[0x0201];
  const tLen = ifd1[0x0202];
  if (typeof tOff === 'number' && typeof tLen === 'number' && tLen > 0 && tOff + tLen <= buf.length) {
    thumbnail = buf.slice(tOff, tOff + tLen);
  }
  return { littleEndian: le, ifd0, exif, gps, ifd1, thumbnail };
}

/** Convert EXIF degrees/minutes/seconds + ref into signed decimal degrees. */
export function dmsToDecimal(dms: TagValue | undefined, ref: TagValue | undefined): number | null {
  if (dms === undefined) return null;
  const parts = Array.isArray(dms) ? dms : typeof dms === 'number' ? [dms] : null;
  if (!parts || parts.some((p) => !Number.isFinite(p))) return null;
  const [d = 0, m = 0, s = 0] = parts;
  let v = d + m / 60 + s / 3600;
  if (typeof ref === 'string' && /^[SW]/i.test(ref)) v = -v;
  return Math.round(v * 1e6) / 1e6;
}
