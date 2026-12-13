import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanBytes } from '../src/lib/clean';
import { inspect } from '../src/lib/inspect';
import { imageDataBytes, jpegSize, parseJpeg, segmentKind, stripJpeg, SOS } from '../src/lib/jpeg';
import { crc32, parsePng, pngCrcOk, pngTexts, stripPng } from '../src/lib/png';
import { parseTiff, dmsToDecimal } from '../src/lib/tiff';
import { parseWebp, stripWebp, webpFlags, webpSize, VP8X_EXIF, VP8X_ICC, VP8X_XMP } from '../src/lib/webp';

const fx = (n: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures', n)));
const sample = fx('sample.jpg');
const small = fx('small.jpg');
const png = fx('sample.png');
const webp = fx('sample.webp');

describe('JPEG segment parser', () => {
  it('lists the metadata segments in order', () => {
    const kinds = parseJpeg(sample).segments.filter((s) => s.marker >= 0xe0 || s.marker === 0xfe).map(segmentKind);
    expect(kinds).toEqual(['JFIF', 'EXIF', 'XMP', 'ICC profile', 'IPTC / Photoshop', 'Comment']);
  });

  it('segments tile the file exactly from SOI to EOI', () => {
    const { segments, end } = parseJpeg(sample);
    let pos = 0;
    for (const s of segments) {
      expect(s.offset).toBe(pos);
      pos += s.length;
    }
    expect(pos).toBe(end);
    expect(end).toBe(sample.length);
  });

  it('handles progressive JPEGs with many scans and reports trailing bytes', () => {
    const { segments, trailer } = parseJpeg(small);
    expect(segments.filter((s) => s.marker === SOS).length).toBeGreaterThan(1);
    expect(new TextDecoder().decode(trailer)).toBe('TRAILER-AFTER-EOI');
  });

  it('reads dimensions from SOF', () => {
    expect(jpegSize(sample)).toEqual({ width: 1600, height: 1067 });
    expect(jpegSize(small)).toEqual({ width: 64, height: 48 });
  });

  it('rejects non-JPEG input', () => {
    expect(() => parseJpeg(png)).toThrow(/Not a JPEG/);
  });
});

describe('TIFF / EXIF reader', () => {
  const exifSeg = parseJpeg(sample).segments.find((s) => segmentKind(s) === 'EXIF')!;
  const t = parseTiff(exifSeg.data.subarray(6))!;

  it('reads IFD0, Exif and GPS tags (big-endian)', () => {
    expect(t.littleEndian).toBe(false);
    expect(t.ifd0[0x010f]).toBe('Fictional Optics');
    expect(t.exif[0xa431]).toBe('SN-0042-7781-FAKE');
    expect(t.gps[1]).toBe('N');
  });

  it('extracts the IFD1 thumbnail as a JPEG', () => {
    expect(t.thumbnail).toBeDefined();
    expect(t.thumbnail![0]).toBe(0xff);
    expect(t.thumbnail![1]).toBe(0xd8);
    expect(jpegSize(t.thumbnail!)!.width).toBe(160);
  });

  it('reads little-endian EXIF too', () => {
    const seg = parseJpeg(small).segments.find((s) => segmentKind(s) === 'EXIF')!;
    const le = parseTiff(seg.data.subarray(6))!;
    expect(le.littleEndian).toBe(true);
    expect(le.ifd0[0x0112]).toBe(6);
  });

  it('converts DMS to signed decimal degrees', () => {
    expect(dmsToDecimal([48, 51, 30.13], 'N')).toBeCloseTo(48.858369, 5);
    expect(dmsToDecimal([33, 51, 24.42], 'S')).toBeCloseTo(-33.856783, 5);
    expect(dmsToDecimal([2, 17, 40.13], 'W')).toBeLessThan(0);
    expect(dmsToDecimal(undefined, 'N')).toBeNull();
  });

  it('returns null on garbage', () => {
    expect(parseTiff(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
  });
});

describe('JPEG lossless strip', () => {
  const out = stripJpeg(sample);

  it('removes EXIF, XMP, IPTC and comments; keeps JFIF and ICC by default', () => {
    expect(out.removed).toEqual(['EXIF', 'XMP', 'IPTC / Photoshop', 'Comment']);
    expect(out.kept).toEqual(['JFIF', 'ICC profile']);
    const kinds = parseJpeg(out.bytes).segments.filter((s) => s.marker >= 0xe0 || s.marker === 0xfe).map(segmentKind);
    expect(kinds).toEqual(['JFIF', 'ICC profile']);
  });

  it('leaves the image data byte-for-byte identical', () => {
    expect(Buffer.from(imageDataBytes(out.bytes)).equals(Buffer.from(imageDataBytes(sample)))).toBe(true);
    // and the entropy-coded scan itself is the same bytes
    const scan = (b: Uint8Array) => {
      const s = parseJpeg(b).segments.find((x) => x.marker === SOS)!;
      return Buffer.from(b.subarray(s.offset, s.offset + s.length));
    };
    expect(scan(out.bytes).equals(scan(sample))).toBe(true);
  });

  it('re-parsing the output finds no EXIF or GPS', () => {
    const r = inspect(out.bytes);
    expect(r.gps).toBeUndefined();
    expect(r.findings.map((f) => f.id)).toEqual(['icc']);
    expect(Buffer.from(out.bytes).includes(Buffer.from('Exif\0\0'))).toBe(false);
    expect(Buffer.from(out.bytes).includes(Buffer.from('SN-0042'))).toBe(false);
  });

  it('can drop the ICC profile too', () => {
    const r = stripJpeg(sample, { keepIcc: false });
    expect(r.removed).toContain('ICC profile');
    expect(inspect(r.bytes).findings).toEqual([]);
  });

  it('drops bytes after EOI and keeps every scan of a progressive JPEG', () => {
    const r = stripJpeg(small);
    expect(r.removed).toContain('17 bytes after end of image');
    expect(r.bytes[r.bytes.length - 2]).toBe(0xff);
    expect(r.bytes[r.bytes.length - 1]).toBe(0xd9);
    expect(Buffer.from(imageDataBytes(r.bytes)).equals(Buffer.from(imageDataBytes(small)))).toBe(true);
  });

  it('is idempotent', () => {
    const twice = stripJpeg(out.bytes);
    expect(Buffer.from(twice.bytes).equals(Buffer.from(out.bytes))).toBe(true);
    expect(twice.removed).toEqual([]);
  });

  it('removes the thumbnail from a JFIF APP0 header', () => {
    // Build SOI + JFIF APP0 with a 1x1 RGB thumbnail + EOI
    const jfif = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x13, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 2, 0, 0, 1, 0, 1, 1, 1, 9, 9, 9, 0xff, 0xd9];
    const r = stripJpeg(new Uint8Array(jfif));
    expect(Array.from(r.bytes)).toEqual([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 2, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
  });
});

describe('PNG strip', () => {
  it('reads text chunks including XMP in iTXt', () => {
    const texts = pngTexts(parsePng(png));
    expect(texts.map((t) => t.keyword)).toEqual(['Author', 'Software', 'Comment', 'XML:com.adobe.xmp']);
    expect(texts[0].text).toBe('Alex Example');
    expect(texts[3].text).toContain('x:xmpmeta');
  });

  it('drops text, time and eXIf but keeps critical and colour chunks', () => {
    const r = stripPng(png);
    expect(r.removed).toEqual(['eXIf', 'tEXt', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
    const types = parsePng(r.bytes).map((c) => c.type);
    expect(types[0]).toBe('IHDR');
    expect(types.slice(1, 4)).toEqual(['iCCP', 'gAMA', 'pHYs']);
    expect(types.at(-1)).toBe('IEND');
    expect(types).not.toContain('eXIf');
    expect(pngCrcOk(r.bytes)).toBe(true);
  });

  it('keeps IDAT bytes identical and can drop colour chunks', () => {
    const idat = (b: Uint8Array) => Buffer.concat(parsePng(b).filter((c) => c.type === 'IDAT').map((c) => Buffer.from(c.data)));
    const r = stripPng(png, { keepColor: false });
    expect(idat(r.bytes).equals(idat(png))).toBe(true);
    expect(parsePng(r.bytes).map((c) => c.type).filter((t) => t !== 'IDAT')).toEqual(['IHDR', 'IEND']);
    expect(inspect(r.bytes).findings).toEqual([]);
  });

  it('computes standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});

describe('WebP strip', () => {
  it('parses VP8X flags and canvas size', () => {
    const chunks = parseWebp(webp);
    expect(chunks.map((c) => c.fourcc)).toEqual(['VP8X', 'ICCP', 'VP8 ', 'EXIF', 'XMP ']);
    expect(webpFlags(chunks)! & (VP8X_EXIF | VP8X_XMP | VP8X_ICC)).toBe(VP8X_EXIF | VP8X_XMP | VP8X_ICC);
    expect(webpSize(chunks)).toEqual({ width: 80, height: 54 });
  });

  it('removes EXIF and XMP chunks, clears their flags and fixes the RIFF size', () => {
    const r = stripWebp(webp);
    const chunks = parseWebp(r.bytes);
    expect(chunks.map((c) => c.fourcc)).toEqual(['VP8X', 'ICCP', 'VP8 ']);
    expect(webpFlags(chunks)! & (VP8X_EXIF | VP8X_XMP)).toBe(0);
    expect(webpFlags(chunks)! & VP8X_ICC).toBe(VP8X_ICC);
    const riffSize = new DataView(r.bytes.buffer, r.bytes.byteOffset).getUint32(4, true);
    expect(riffSize).toBe(r.bytes.length - 8);
    const vp8 = (b: Uint8Array) => Buffer.from(parseWebp(b).find((c) => c.fourcc === 'VP8 ')!.data);
    expect(vp8(r.bytes).equals(vp8(webp))).toBe(true);
  });

  it('drops ICCP and its flag when colour is not kept', () => {
    const r = stripWebp(webp, { keepIcc: false });
    expect(webpFlags(parseWebp(r.bytes))! & VP8X_ICC).toBe(0);
    expect(inspect(r.bytes).findings).toEqual([]);
  });
});

describe('cleanBytes dispatcher', () => {
  it('cleans all three formats so re-inspection finds no GPS', () => {
    for (const b of [sample, small, png, webp]) {
      const before = inspect(b);
      expect(before.gps).toBeDefined();
      const after = inspect(cleanBytes(b).bytes);
      expect(after.gps).toBeUndefined();
      expect(after.findings.some((f) => f.severity === 'high')).toBe(false);
    }
  });

  it('refuses HEIC and unknown files with a clear message', () => {
    const heic = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0]);
    expect(() => cleanBytes(heic)).toThrow(/HEIC must be converted/);
    expect(() => cleanBytes(new Uint8Array(20))).toThrow(/Unsupported/);
  });
});

it('flags a missing IEND and refuses to export a truncated PNG', () => {
  const truncated = png.slice(0, -12);
  expect(inspect(truncated).error).toMatch(/IEND/);
  expect(() => cleanBytes(truncated)).toThrow(/IEND/);
  expect(() => cleanBytes(png.slice(0, 8))).toThrow(/IEND/);
});
