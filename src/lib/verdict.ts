/**
 * One-line, plain-language summary of a report for the UI ("This photo reveals
 * your location and camera serial number"). Copy only: no parsing happens here.
 */

import { privacyFindings, type Report } from './inspect';

export type Tone = 'high' | 'medium' | 'ok' | 'warn' | 'error';

export interface Verdict {
  tone: Tone;
  title: string;
  sub: string;
  /** Number of privacy findings. */
  count: number;
}

/** Most revealing first. Only the first three are named in the title. */
const PHRASES: [string, string][] = [
  ['gps', 'your location'],
  ['owner', 'a name'],
  ['serial', 'camera serial number'],
  ['lens-serial', 'lens serial number'],
  ['host', 'computer name'],
  ['date', 'when it was taken'],
  ['camera', 'camera model'],
  ['thumbnail', 'a hidden preview image'],
  ['unique-id', 'a unique image ID'],
  ['xmp', 'editing details'],
  ['iptc', 'caption and credit details'],
  ['makernote', 'camera maker data'],
  ['trailer', 'hidden data'],
  ['software', 'the editing software'],
];

export function listJoin(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function verdictOf(r: Report): Verdict {
  const findings = privacyFindings(r);
  const count = findings.length;
  if (r.format === 'unknown') return { tone: 'error', title: 'This file is not a photo Photo Scrub can read', sub: 'Use a JPEG, PNG, WebP or HEIC file.', count };
  if (r.format === 'heic')
    return { tone: 'warn', title: 'HEIC photos usually reveal your location', sub: 'Cleaning converts it to a JPEG with no metadata. This needs a browser that can open HEIC, such as Safari.', count };

  const ids = new Set(findings.map((f) => f.id));
  const phrases: { text: string; covers: number }[] = [];
  for (const [id, phrase] of PHRASES) {
    if (!ids.has(id)) continue;
    if (id === 'lens-serial' && ids.has('serial')) continue;
    const both = id === 'serial' && ids.has('lens-serial');
    phrases.push({ text: both ? 'serial numbers' : phrase, covers: both ? 2 : 1 });
  }
  if (!count) {
    if (r.error) return { tone: 'warn', title: 'Part of this file could not be read', sub: 'Cleaning may fail. Re-saving it in another app first can help.', count };
    return { tone: 'ok', title: 'No hidden details found', sub: 'Still look at the picture itself for faces, signs or screens before you share.', count };
  }
  const named = phrases.slice(0, 3);
  const high = findings.some((f) => f.severity === 'high');
  const title = named.length ? `This photo reveals ${listJoin(named.map((p) => p.text))}` : `This photo has ${count} hidden detail${count === 1 ? '' : 's'}`;
  const rest = count - named.reduce((n, p) => n + p.covers, 0);
  const sub = rest > 0 && named.length ? `Plus ${rest} more hidden detail${rest === 1 ? '' : 's'}. Cleaning removes them without changing the pixels.` : `Cleaning removes ${count === 1 ? 'it' : 'them'} without changing the pixels.`;
  return { tone: high ? 'high' : 'medium', title, sub, count };
}
