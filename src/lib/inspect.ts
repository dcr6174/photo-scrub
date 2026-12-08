/**
 * Turn raw file bytes into a plain-language report of what the file reveals.
 * Pure TypeScript: works in the browser, in a worker and in Node tests.
 */

import { isJpeg, jpegSize, parseJpeg, segmentKind } from './jpeg';
import { isPng, parsePng, pngSize, pngTexts } from './png';
import { dmsToDecimal, parseTiff, type TiffData, type TagValue } from './tiff';
import { isWebp, parseWebp, webpSize } from './webp';

export type Format = 'jpeg' | 'png' | 'webp' | 'heic' | 'unknown';

export type Severity = 'high' | 'medium' | 'low';

export interface Finding {
  /** Stable id used for before/after diffs. */
  id: string;
  label: string;
  value: string;
  severity: Severity;
}

export interface Gps {
  lat: number;
  lon: number;
  altitude?: number;
}

export interface Report {
  format: Format;
  width?: number;
  height?: number;
  orientation?: number;
  gps?: Gps;
  thumbnail?: Uint8Array;
  findings: Finding[];
  /** Raw container blocks seen (e.g. "EXIF", "XMP", "tEXt"), for the technical view. */
  blocks: string[];
  error?: string;
}

export function detectFormat(b: Uint8Array): Format {
  if (isJpeg(b)) return 'jpeg';
  if (isPng(b)) return 'png';
  if (isWebp(b)) return 'webp';
  if (b.length >= 12 && String.fromCharCode(b[4], b[5], b[6], b[7]) === 'ftyp') {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|avif|avis)$/.test(brand)) return 'heic';
  }
  return 'unknown';
}

const str = (v: TagValue | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** "2026:03:14 09:26:53" -> "2026-03-14 09:26:53" */
export function formatExifDate(v: string): string {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(v);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}${m[6] ? ':' + m[6] : ''}` : v;
}

export function formatCoord(g: Gps): string {
  const lat = `${Math.abs(g.lat).toFixed(5)}° ${g.lat >= 0 ? 'N' : 'S'}`;
  const lon = `${Math.abs(g.lon).toFixed(5)}° ${g.lon >= 0 ? 'E' : 'W'}`;
  return `${lat}, ${lon}`;
}

/** A link the user may choose to open. Opening it shares the coordinates with OpenStreetMap. */
export function mapLink(g: Gps): string {
  return `https://www.openstreetmap.org/?mlat=${g.lat}&mlon=${g.lon}#map=16/${g.lat}/${g.lon}`;
}

function tiffFindings(t: TiffData, report: Report, source: string) {
  const f = report.findings;
  const lat = dmsToDecimal(t.gps[2], t.gps[1]);
  const lon = dmsToDecimal(t.gps[4], t.gps[3]);
  if (lat !== null && lon !== null && !(lat === 0 && lon === 0)) {
    const alt = typeof t.gps[6] === 'number' ? (t.gps[5] instanceof Uint8Array && t.gps[5][0] === 1 ? -t.gps[6] : t.gps[6]) : undefined;
    report.gps = { lat, lon, altitude: alt };
    f.push({ id: 'gps', label: 'GPS location', value: formatCoord(report.gps) + (alt !== undefined ? ` · ${Math.round(alt)} m altitude` : ''), severity: 'high' });
  } else if (Object.keys(t.gps).length > 0) {
    f.push({ id: 'gps-other', label: 'GPS block', value: 'Present (no usable coordinates)', severity: 'medium' });
  }
  const make = str(t.ifd0[0x010f]);
  const model = str(t.ifd0[0x0110]);
  if (make || model) {
    const v = make && model && model.toLowerCase().startsWith(make.toLowerCase()) ? model : [make, model].filter(Boolean).join(' ');
    f.push({ id: 'camera', label: 'Camera', value: v, severity: 'medium' });
  }
  const serial = str(t.exif[0xa431]) ?? str(t.ifd0[0xc62f]);
  if (serial) f.push({ id: 'serial', label: 'Camera serial number', value: serial, severity: 'high' });
  const lensSerial = str(t.exif[0xa435]);
  if (lensSerial) f.push({ id: 'lens-serial', label: 'Lens serial number', value: lensSerial, severity: 'high' });
  const lens = str(t.exif[0xa434]);
  if (lens) f.push({ id: 'lens', label: 'Lens', value: lens, severity: 'low' });
  const owner = str(t.exif[0xa430]) ?? str(t.ifd0[0x013b]);
  if (owner) f.push({ id: 'owner', label: 'Owner / artist name', value: owner, severity: 'high' });
  const copyright = str(t.ifd0[0x8298]);
  if (copyright) f.push({ id: 'copyright', label: 'Copyright', value: copyright, severity: 'low' });
  const taken = str(t.exif[0x9003]) ?? str(t.exif[0x9004]) ?? str(t.ifd0[0x0132]);
  if (taken) {
    const tz = str(t.exif[0x9011]);
    f.push({ id: 'date', label: 'Date taken', value: formatExifDate(taken) + (tz ? ` (UTC${tz})` : ''), severity: 'medium' });
  }
  const sw = str(t.ifd0[0x0131]);
  if (sw) f.push({ id: 'software', label: 'Software', value: sw, severity: 'low' });
  const host = str(t.ifd0[0x013c]);
  if (host) f.push({ id: 'host', label: 'Computer name', value: host, severity: 'medium' });
  const desc = str(t.ifd0[0x010e]);
  if (desc) f.push({ id: 'description', label: 'Description', value: desc, severity: 'low' });
  const uid = str(t.exif[0xa420]);
  if (uid) f.push({ id: 'unique-id', label: 'Unique image ID', value: uid, severity: 'medium' });
  if (t.exif[0x927c] !== undefined) f.push({ id: 'makernote', label: 'Maker notes', value: 'Present (vendor data; can include serials and settings)', severity: 'medium' });
  const o = t.ifd0[0x0112];
  if (typeof o === 'number') {
    report.orientation = o;
    if (o !== 1) f.push({ id: 'orientation', label: 'Rotation flag', value: orientationText(o), severity: 'low' });
  }
  if (t.thumbnail) {
    report.thumbnail = t.thumbnail;
    f.push({ id: 'thumbnail', label: 'Embedded thumbnail', value: `${(t.thumbnail.length / 1024).toFixed(1)} KB preview (may show the photo before edits or crops)`, severity: 'medium' });
  }
  report.blocks.push(source);
}

export function orientationText(o: number): string {
  return (
    {
      1: 'Normal',
      2: 'Mirrored',
      3: 'Rotated 180°',
      4: 'Mirrored vertically',
      5: 'Mirrored + rotated 90°',
      6: 'Rotated 90° clockwise',
      7: 'Mirrored + rotated 270°',
      8: 'Rotated 90° counter-clockwise',
    } as Record<number, string>
  )[o] ?? `Unknown (${o})`;
}

function xmpFindings(xml: string, report: Report) {
  const tool = /CreatorTool(?:="|>)([^"<]+)/.exec(xml)?.[1];
  const creator = /<dc:creator>[\s\S]*?<rdf:li[^>]*>([^<]+)</.exec(xml)?.[1];
  const hasGps = /GPSLatitude/.test(xml);
  const bits = ['Present'];
  if (creator) bits.push(`creator "${creator}"`);
  if (tool) bits.push(`tool "${tool}"`);
  if (hasGps) bits.push('includes GPS');
  if (/photoshop:History|stEvt:/.test(xml)) bits.push('includes edit history');
  push(report, { id: 'xmp', label: 'XMP metadata', value: bits.join(' · '), severity: hasGps || creator ? 'high' : 'medium' });
}

function push(report: Report, f: Finding) {
  if (!report.findings.some((x) => x.id === f.id)) report.findings.push(f);
}

export function inspect(bytes: Uint8Array): Report {
  const format = detectFormat(bytes);
  const report: Report = { format, findings: [], blocks: [] };
  try {
    if (format === 'jpeg') inspectJpeg(bytes, report);
    else if (format === 'png') inspectPng(bytes, report);
    else if (format === 'webp') inspectWebp(bytes, report);
    else if (format === 'heic') {
      report.blocks.push('HEIF container');
      report.findings.push({
        id: 'heic',
        label: 'HEIC / HEIF photo',
        value: 'Usually carries EXIF and GPS. It must be converted to JPEG to clean it; conversion drops all metadata.',
        severity: 'high',
      });
    }
  } catch (e) {
    report.error = e instanceof Error ? e.message : String(e);
  }
  return report;
}

function inspectJpeg(b: Uint8Array, report: Report) {
  const size = jpegSize(b);
  if (size) Object.assign(report, size);
  const { segments, trailer } = parseJpeg(b);
  for (const s of segments) {
    if (!((s.marker >= 0xe0 && s.marker <= 0xef) || s.marker === 0xfe)) continue;
    const kind = segmentKind(s);
    report.blocks.push(kind);
    if (kind === 'EXIF') {
      const t = parseTiff(s.data.subarray(6));
      if (t) tiffFindings(t, report, 'EXIF');
    } else if (kind === 'XMP') {
      xmpFindings(new TextDecoder().decode(s.data.subarray(29)), report);
    } else if (kind === 'IPTC / Photoshop') {
      push(report, { id: 'iptc', label: 'IPTC / Photoshop data', value: iptcSummary(s.data), severity: 'medium' });
    } else if (kind === 'Comment') {
      const text = new TextDecoder().decode(s.data).replace(/\0+$/, '');
      push(report, { id: 'comment', label: 'Comment', value: text.slice(0, 120) || '(empty)', severity: 'low' });
    } else if (kind === 'ICC profile') {
      push(report, { id: 'icc', label: 'Colour profile (ICC)', value: 'Present (describes colours; not personal)', severity: 'low' });
    } else if (kind === 'MPF (multi-picture)') {
      push(report, { id: 'mpf', label: 'Extra images (MPF)', value: 'Additional images or depth maps are stored in the file', severity: 'medium' });
    } else if (kind === 'JFXX thumbnail') {
      push(report, { id: 'jfxx', label: 'JFIF thumbnail', value: 'Present', severity: 'low' });
    }
  }
  if (trailer.length > 0) {
    push(report, { id: 'trailer', label: 'Hidden data after image', value: `${trailer.length.toLocaleString('en')} bytes after the end-of-image marker`, severity: 'medium' });
  }
}

function iptcSummary(d: Uint8Array): string {
  // Look for IPTC datasets 2:80 (by-line), 2:90 (city), 2:101 (country), 2:120 (caption).
  const names: Record<number, string> = { 80: 'by-line', 90: 'city', 95: 'state', 101: 'country', 120: 'caption', 116: 'copyright' };
  const found: string[] = [];
  for (let i = 0; i + 5 < d.length; i++) {
    if (d[i] === 0x1c && d[i + 1] === 0x02 && names[d[i + 2]]) {
      const len = (d[i + 3] << 8) | d[i + 4];
      const v = new TextDecoder().decode(d.subarray(i + 5, i + 5 + len));
      found.push(`${names[d[i + 2]]} "${v}"`);
      i += 4 + len;
    }
  }
  return found.length ? found.join(' · ') : 'Present';
}

function inspectPng(b: Uint8Array, report: Report) {
  const chunks = parsePng(b);
  const size = pngSize(chunks);
  if (size) Object.assign(report, size);
  for (const c of chunks) if (!/^(IHDR|IDAT|IEND|PLTE)$/.test(c.type)) report.blocks.push(c.type);
  const exif = chunks.find((c) => c.type === 'eXIf');
  if (exif) {
    const t = parseTiff(exif.data);
    if (t) tiffFindings(t, report, 'eXIf');
  }
  for (const t of pngTexts(chunks)) {
    if (t.keyword === 'XML:com.adobe.xmp') xmpFindings(t.text, report);
    else
      report.findings.push({
        id: `text:${t.keyword}`,
        label: `Text: ${t.keyword}`,
        value: t.text.slice(0, 120) || '(empty)',
        severity: /author|creator|owner|location|gps|comment|description/i.test(t.keyword) ? 'medium' : 'low',
      });
  }
  const time = chunks.find((c) => c.type === 'tIME');
  if (time && time.data.length >= 7) {
    const d = time.data;
    const pad = (n: number) => String(n).padStart(2, '0');
    const v = `${(d[0] << 8) | d[1]}-${pad(d[2])}-${pad(d[3])} ${pad(d[4])}:${pad(d[5])}:${pad(d[6])} UTC`;
    push(report, { id: 'png-time', label: 'Last modified', value: v, severity: 'low' });
  }
  if (chunks.some((c) => c.type === 'iCCP')) push(report, { id: 'icc', label: 'Colour profile (ICC)', value: 'Present (describes colours; not personal)', severity: 'low' });
}

function inspectWebp(b: Uint8Array, report: Report) {
  const chunks = parseWebp(b);
  const size = webpSize(chunks);
  if (size) Object.assign(report, size);
  for (const c of chunks) {
    const id = c.fourcc.trim();
    if (!/^(VP8|VP8L|VP8X|ALPH|ANIM|ANMF)$/.test(id)) report.blocks.push(id);
    if (id === 'EXIF') {
      // Some writers prefix the TIFF block with "Exif\0\0".
      const data = c.data[0] === 0x45 && c.data[1] === 0x78 ? c.data.subarray(6) : c.data;
      const t = parseTiff(data);
      if (t) tiffFindings(t, report, 'EXIF');
    } else if (id === 'XMP') {
      xmpFindings(new TextDecoder().decode(c.data), report);
    } else if (id === 'ICCP') {
      push(report, { id: 'icc', label: 'Colour profile (ICC)', value: 'Present (describes colours; not personal)', severity: 'low' });
    }
  }
}

/** Findings that matter for privacy (ICC and orientation are technical, not personal). */
export function privacyFindings(r: Report): Finding[] {
  return r.findings.filter((f) => f.id !== 'icc' && f.id !== 'orientation');
}

export const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** Short chips for the batch table, ordered by severity. */
export function revealChips(r: Report): string[] {
  const map: Record<string, string> = {
    gps: 'Location',
    serial: 'Serial no.',
    'lens-serial': 'Serial no.',
    owner: 'Name',
    camera: 'Camera',
    date: 'Date',
    software: 'Software',
    thumbnail: 'Thumbnail',
    xmp: 'XMP',
    iptc: 'IPTC',
    makernote: 'Maker notes',
    heic: 'HEIC',
    trailer: 'Hidden data',
  };
  const out: string[] = [];
  for (const f of [...r.findings].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])) {
    const chip = map[f.id] ?? (f.id.startsWith('text:') ? 'Text' : undefined);
    if (chip && !out.includes(chip)) out.push(chip);
  }
  return out;
}

export interface DiffRow {
  id: string;
  label: string;
  before: string;
  after: string | null;
  severity: Severity;
}

/** Compare reports before and after cleaning. after === null means removed. */
export function diffReports(before: Report, after: Report): DiffRow[] {
  const rows: DiffRow[] = before.findings.map((f) => {
    const a = after.findings.find((x) => x.id === f.id);
    return { id: f.id, label: f.label, before: f.value, after: a ? a.value : null, severity: f.severity };
  });
  for (const a of after.findings) {
    if (!before.findings.some((f) => f.id === a.id)) rows.push({ id: a.id, label: a.label, before: '—', after: a.value, severity: a.severity });
  }
  return rows;
}
