import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inspect } from '../src/lib/inspect';
import { listJoin, verdictOf } from '../src/lib/verdict';

const fixture = (n: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));

describe('verdictOf', () => {
  it('names the most revealing items first for the sample photo', () => {
    const v = verdictOf(inspect(fixture('sample.jpg')));
    expect(v.tone).toBe('high');
    expect(v.title).toMatch(/^This photo reveals your location, a name and serial numbers$/);
    expect(v.sub).toMatch(/^Plus \d+ more hidden details/);
  });

  it('reports a clean file as ok', () => {
    const v = verdictOf({ format: 'jpeg', findings: [{ id: 'icc', label: 'ICC', value: 'x', severity: 'low' }], blocks: [] });
    expect(v.tone).toBe('ok');
    expect(v.count).toBe(0);
  });

  it('handles unknown and HEIC files', () => {
    expect(verdictOf({ format: 'unknown', findings: [], blocks: [] }).tone).toBe('error');
    expect(verdictOf(inspect(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]))).tone).toBe('warn');
  });

  it('joins lists in plain English', () => {
    expect(listJoin(['a'])).toBe('a');
    expect(listJoin(['a', 'b'])).toBe('a and b');
    expect(listJoin(['a', 'b', 'c'])).toBe('a, b and c');
  });
});
