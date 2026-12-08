import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanBytes } from '../src/lib/clean';
import { detectFormat, diffReports, formatExifDate, inspect, mapLink, privacyFindings, revealChips } from '../src/lib/inspect';

const fx = (n: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures', n)));

describe('inspect: what this photo reveals', () => {
  const r = inspect(fx('sample.jpg'));
  const byId = Object.fromEntries(r.findings.map((f) => [f.id, f]));

  it('finds GPS coordinates as decimal degrees with altitude', () => {
    expect(r.gps!.lat).toBeCloseTo(48.85837, 4);
    expect(r.gps!.lon).toBeCloseTo(2.294481, 4);
    expect(r.gps!.altitude).toBe(35);
    expect(byId.gps.value).toMatch(/^48\.8583\d° N, 2\.2944\d° E · 35 m altitude$/);
    expect(byId.gps.severity).toBe('high');
  });

  it('finds camera, serials, owner, date, software and thumbnail', () => {
    expect(byId.camera.value).toBe('Fictional Optics FO-Mark II');
    expect(byId.serial.value).toBe('SN-0042-7781-FAKE');
    expect(byId['lens-serial'].value).toBe('LENS-99-123-FAKE');
    expect(byId.owner.value).toBe('Alex Example');
    expect(byId.date.value).toBe('2026-03-14 09:26:53 (UTC+01:00)');
    expect(byId.software.value).toBe('SnapEdit 4.2 (fictional)');
    expect(byId.thumbnail).toBeDefined();
    expect(r.thumbnail).toBeInstanceOf(Uint8Array);
  });

  it('reports XMP (with GPS and creator) and IPTC fields', () => {
    expect(byId.xmp.value).toContain('creator "Alex Example"');
    expect(byId.xmp.value).toContain('includes GPS');
    expect(byId.iptc.value).toBe('by-line "Alex Example" · city "Example City"');
    expect(byId.comment.value).toContain('fictional camera');
  });

  it('reports orientation and hidden trailer bytes for the small fixture', () => {
    const s = inspect(fx('small.jpg'));
    expect(s.orientation).toBe(6);
    expect(s.findings.find((f) => f.id === 'orientation')!.value).toBe('Rotated 90° clockwise');
    expect(s.findings.find((f) => f.id === 'trailer')!.value).toBe('17 bytes after the end-of-image marker');
    expect(s.gps!.lat).toBeLessThan(0);
  });

  it('summarises PNG text, time and eXIf chunks', () => {
    const p = inspect(fx('sample.png'));
    const ids = p.findings.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['gps', 'camera', 'text:Author', 'text:Software', 'text:Comment', 'xmp', 'png-time', 'icc']));
    expect(p.findings.find((f) => f.id === 'png-time')!.value).toBe('2026-03-14 09:26:53 UTC');
    expect(p.width).toBe(80);
  });

  it('detects formats including HEIC', () => {
    expect(detectFormat(fx('sample.webp'))).toBe('webp');
    const heic = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    expect(detectFormat(heic)).toBe('heic');
    expect(inspect(heic).findings[0].id).toBe('heic');
    expect(detectFormat(new TextEncoder().encode('hello world!'))).toBe('unknown');
  });

  it('does not throw on a truncated file; reports an error instead', () => {
    const bad = fx('sample.jpg').slice(0, 300);
    const t = inspect(bad);
    expect(t.format).toBe('jpeg');
    expect(t.error).toBeTruthy();
  });

  it('orders chips by severity and filters technical findings', () => {
    const chips = revealChips(r);
    expect(chips[0]).toBe('Location');
    expect(chips).toEqual(expect.arrayContaining(['Serial no.', 'Name', 'Camera', 'Date', 'Thumbnail', 'XMP', 'IPTC']));
    expect(privacyFindings(r).some((f) => f.id === 'icc')).toBe(false);
  });

  it('builds a before/after diff marking removed items', () => {
    const after = inspect(cleanBytes(fx('sample.jpg')).bytes);
    const rows = diffReports(r, after);
    expect(rows.find((x) => x.id === 'gps')!.after).toBeNull();
    expect(rows.find((x) => x.id === 'icc')!.after).not.toBeNull();
    expect(rows.filter((x) => x.after !== null).map((x) => x.id)).toEqual(['icc']);
  });

  it('formats dates and builds a map link without contacting anything', () => {
    expect(formatExifDate('2024:01:02 03:04:05')).toBe('2024-01-02 03:04:05');
    expect(formatExifDate('garbage')).toBe('garbage');
    expect(mapLink({ lat: 1.5, lon: -2.25 })).toBe('https://www.openstreetmap.org/?mlat=1.5&mlon=-2.25#map=16/1.5/-2.25');
  });
});
