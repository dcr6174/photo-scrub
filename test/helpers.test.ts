import { describe, expect, it } from 'vitest';
import { clampBox, dragBox, fromPoints, hitTest, iou, padBox, scaleBox, toPixelRect, type Box } from '../src/lib/boxes';
import { cleanName, formatBytes, uniqueNames } from '../src/lib/filename';
import { applyEffect, blurRadius, pixelate, type Pixels } from '../src/lib/redact';

const box = (x: number, y: number, w: number, h: number): Box => ({ id: 't', x, y, w, h, source: 'manual' });

describe('filenames', () => {
  it('adds a -clean suffix and normalises the extension', () => {
    expect(cleanName('IMG_1234.JPG')).toBe('IMG_1234-clean.jpg');
    expect(cleanName('holiday.photo.png')).toBe('holiday.photo-clean.png');
    expect(cleanName('C:\\Users\\me\\pic.jpeg')).toBe('pic-clean.jpeg');
    expect(cleanName('noext')).toBe('noext-clean');
  });

  it('switches extension when the format changes and avoids double suffixes', () => {
    expect(cleanName('IMG_0001.HEIC', 'jpeg')).toBe('IMG_0001-clean.jpg');
    expect(cleanName('shot.jpeg', 'jpeg')).toBe('shot-clean.jpeg');
    expect(cleanName('a-clean.jpg')).toBe('a-clean.jpg');
    expect(cleanName('bad:name?.png')).toBe('bad_name_-clean.png');
  });

  it('makes zip entry names unique (case-insensitive)', () => {
    expect(uniqueNames(['a-clean.jpg', 'b-clean.jpg', 'A-clean.jpg', 'a-clean.jpg'])).toEqual(['a-clean.jpg', 'b-clean.jpg', 'A-clean (2).jpg', 'a-clean (3).jpg']);
  });

  it('formats byte sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.00 MB');
  });
});

describe('box math', () => {
  it('builds boxes from points in any drag direction and clamps to the image', () => {
    expect(fromPoints(50, 40, 10, 10, 100, 100)).toEqual({ x: 10, y: 10, w: 40, h: 30 });
    expect(fromPoints(-20, -5, 300, 50, 100, 100)).toEqual({ x: 0, y: 0, w: 100, h: 50 });
  });

  it('scales between screen and image space round-trip', () => {
    const b = box(10, 20, 30, 40);
    const screen = scaleBox(b, 0.25);
    expect(screen).toMatchObject({ x: 2.5, y: 5, w: 7.5, h: 10 });
    expect(scaleBox(screen, 4)).toMatchObject({ x: 10, y: 20, w: 30, h: 40 });
  });

  it('clamps a moved box inside the image keeping its size', () => {
    expect(clampBox(box(90, -10, 30, 20), 100, 100)).toMatchObject({ x: 70, y: 0, w: 30, h: 20 });
  });

  it('hit-tests corners, edges and the body', () => {
    const b = box(10, 10, 100, 50);
    expect(hitTest(b, 10, 10, 4)).toBe('nw');
    expect(hitTest(b, 110, 60, 4)).toBe('se');
    expect(hitTest(b, 60, 11, 4)).toBe('n');
    expect(hitTest(b, 108, 30, 4)).toBe('e');
    expect(hitTest(b, 60, 30, 4)).toBe('move');
    expect(hitTest(b, 200, 200, 4)).toBeNull();
  });

  it('resizes from handles with a minimum size and image bounds', () => {
    const b = box(10, 10, 100, 50);
    expect(dragBox(b, 'se', 20, 10, 1000, 1000)).toMatchObject({ x: 10, y: 10, w: 120, h: 60 });
    expect(dragBox(b, 'nw', 200, 200, 1000, 1000)).toMatchObject({ w: 8, h: 8 });
    expect(dragBox(b, 'w', -50, 0, 1000, 1000)).toMatchObject({ x: 0, w: 110 });
    expect(dragBox(b, 'move', 2000, 0, 300, 300)).toMatchObject({ x: 200, y: 10 });
  });

  it('pads detections and computes IoU', () => {
    expect(padBox(box(10, 10, 100, 100), 0.1, 1000, 1000)).toMatchObject({ x: 0, y: 0, w: 120, h: 120 });
    expect(iou(box(0, 0, 10, 10), box(0, 0, 10, 10))).toBe(1);
    expect(iou(box(0, 0, 10, 10), box(5, 0, 10, 10))).toBeCloseTo(1 / 3, 5);
    expect(iou(box(0, 0, 10, 10), box(20, 20, 5, 5))).toBe(0);
  });

  it('converts to integer pixel rects that cover the box', () => {
    expect(toPixelRect({ x: 1.6, y: 2.2, w: 3, h: 3 }, 100, 100)).toEqual({ x: 1, y: 2, w: 4, h: 4 });
    expect(toPixelRect({ x: 95.5, y: 0, w: 20, h: 5 }, 100, 100)).toEqual({ x: 95, y: 0, w: 5, h: 5 });
  });
});

describe('redaction effects', () => {
  // 20x20 checkerboard image with a distinct outside region
  function img(): Pixels {
    const w = 20, h = 20;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = (x + y) % 2 ? 255 : 0;
      data.set([v, v, v, 255], i);
    }
    return { data, width: w, height: h };
  }
  const rect = { x: 4, y: 4, w: 10, h: 10 };
  const outsideSame = (a: Pixels, b: Pixels) => {
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
      if (x >= 4 && x < 14 && y >= 4 && y < 14) continue;
      const i = (y * 20 + x) * 4;
      if (a.data[i] !== b.data[i]) return false;
    }
    return true;
  };

  it('solid box fills the region and nothing else', () => {
    const p = img();
    applyEffect(p, rect, { effect: 'solid', strength: 10, color: [1, 2, 3] });
    expect(Array.from(p.data.subarray((5 * 20 + 5) * 4, (5 * 20 + 5) * 4 + 4))).toEqual([1, 2, 3, 255]);
    expect(outsideSame(p, img())).toBe(true);
  });

  it('pixelate averages blocks', () => {
    const p = img();
    pixelate(p, rect, 2);
    const v = p.data[(4 * 20 + 4) * 4];
    expect(Math.abs(v - 127.5)).toBeLessThanOrEqual(1);
    expect(outsideSame(p, img())).toBe(true);
  });

  it('strong blur removes almost all detail inside the region only', () => {
    const p = img();
    applyEffect(p, rect, { effect: 'blur', strength: 10 });
    let min = 255, max = 0;
    for (let y = 4; y < 14; y++) for (let x = 4; x < 14; x++) {
      const v = p.data[(y * 20 + x) * 4];
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    expect(max - min).toBeLessThan(20);
    expect(outsideSame(p, img())).toBe(true);
  });

  it('scales blur radius with the region size', () => {
    expect(blurRadius(400, 400, 10)).toBe(100);
    expect(blurRadius(40, 40, 10)).toBe(10);
    expect(blurRadius(10, 10, 1)).toBe(2);
  });
});
