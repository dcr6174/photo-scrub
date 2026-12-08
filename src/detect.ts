/**
 * On-device face detection with MediaPipe Tasks Vision (BlazeFace short range).
 * The WebAssembly runtime and the model are served from this site; nothing is
 * fetched from a CDN and no image data leaves the page.
 */

import type { FaceDetector } from '@mediapipe/tasks-vision';
import { iou } from './lib/boxes';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}

let detectorPromise: Promise<FaceDetector> | null = null;

/**
 * The WebAssembly runtime prints routine "INFO:" lines through console.error.
 * Route those to console.info while it runs so real errors stay visible.
 */
async function quietInfo<T>(fn: () => T | Promise<T>): Promise<T> {
  const original = console.error;
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && /^(INFO|I\d{4}|W\d{4})/.test(args[0])) console.info(...args);
    else original(...args);
  };
  try {
    return await fn();
  } finally {
    console.error = original;
  }
}

function loadDetector(): Promise<FaceDetector> {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const { FilesetResolver, FaceDetector } = await import('@mediapipe/tasks-vision');
      const base = new URL('./', document.baseURI);
      const fileset = await FilesetResolver.forVisionTasks(new URL('mediapipe/wasm', base).href);
      return quietInfo(() => FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: new URL('models/blaze_face_short_range.tflite', base).href, delegate: 'CPU' },
        runningMode: 'IMAGE',
        minDetectionConfidence: 0.5,
      }));
    })();
    detectorPromise.catch(() => {
      detectorPromise = null;
    });
  }
  return detectorPromise;
}

function run(det: FaceDetector, source: HTMLCanvasElement, ox: number, oy: number, scale: number): Rect[] {
  const res = det.detect(source);
  return res.detections
    .filter((d) => d.boundingBox)
    .map((d) => {
      const b = d.boundingBox!;
      return { x: ox + b.originX * scale, y: oy + b.originY * scale, w: b.width * scale, h: b.height * scale, score: d.categories[0]?.score ?? 0 };
    });
}

/**
 * Detect faces in an image. The short-range model expects faces that fill a
 * good part of the frame, so we also look at overlapping tiles to catch
 * smaller faces in group shots, then merge duplicates.
 */
export async function detectFaces(image: CanvasImageSource, width: number, height: number): Promise<Rect[]> {
  const det = await loadDetector();
  const found: Rect[] = [];
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const regions: Array<[number, number, number, number]> = [[0, 0, width, height]];
  if (Math.max(width, height) >= 900) {
    const tw = width * 0.6;
    const th = height * 0.6;
    for (const fx of [0, 0.4]) for (const fy of [0, 0.4]) regions.push([width * fx, height * fy, tw, th]);
  }
  for (const [rx, ry, rw, rh] of regions) {
    const scale = Math.max(1, Math.max(rw, rh) / 1024);
    canvas.width = Math.round(rw / scale);
    canvas.height = Math.round(rh / scale);
    ctx.drawImage(image, rx, ry, rw, rh, 0, 0, canvas.width, canvas.height);
    found.push(...(await quietInfo(() => run(det, canvas, rx, ry, scale))));
  }
  // Non-maximum suppression.
  found.sort((a, b) => b.score - a.score);
  const kept: Rect[] = [];
  for (const r of found) if (!kept.some((k) => iou(k, r) > 0.3)) kept.push(r);
  return kept;
}
