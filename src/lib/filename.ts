/** Output filename helpers. */

const EXT: Record<string, string> = { jpeg: 'jpg', png: 'png', webp: 'webp' };

/** "IMG_1234.JPG" -> "IMG_1234-clean.jpg". Optionally force a new format (e.g. HEIC -> jpeg). */
export function cleanName(name: string, format?: string): string {
  const base = name.replace(/^.*[\\/]/, '');
  const dot = base.lastIndexOf('.');
  let stem = dot > 0 ? base.slice(0, dot) : base;
  let ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  if (format && EXT[format]) {
    if (!(format === 'jpeg' && (ext === 'jpg' || ext === 'jpeg'))) ext = EXT[format];
  }
  stem = stem.replace(/-clean$/i, '').trim() || 'photo';
  stem = stem.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_');
  return ext ? `${stem}-clean.${ext}` : `${stem}-clean`;
}

/** Make names unique within a ZIP: "a-clean.jpg", "a-clean (2).jpg", ... */
export function uniqueNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const key = n.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count === 1) return n;
    const dot = n.lastIndexOf('.');
    return dot > 0 ? `${n.slice(0, dot)} (${count})${n.slice(dot)}` : `${n} (${count})`;
  });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
