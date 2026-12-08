/** Format-dispatching lossless metadata stripper. */

import { detectFormat, type Format } from './inspect';
import { stripJpeg } from './jpeg';
import { stripPng } from './png';
import { stripWebp } from './webp';

export interface CleanOptions {
  /** Keep colour information (ICC profile; for PNG also gAMA/sRGB/cHRM/pHYs). Default true. */
  keepColor?: boolean;
}

export interface CleanResult {
  bytes: Uint8Array;
  format: Format;
  removed: string[];
  kept: string[];
}

export function cleanBytes(input: Uint8Array, opts: CleanOptions = {}): CleanResult {
  const keepColor = opts.keepColor ?? true;
  const format = detectFormat(input);
  switch (format) {
    case 'jpeg':
      return { format, ...stripJpeg(input, { keepIcc: keepColor }) };
    case 'png':
      return { format, ...stripPng(input, { keepColor }) };
    case 'webp':
      return { format, ...stripWebp(input, { keepIcc: keepColor }) };
    default:
      throw new Error(format === 'heic' ? 'HEIC must be converted before cleaning' : 'Unsupported file type');
  }
}

export const MIME: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
