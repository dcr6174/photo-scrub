import './style.css';
import { clampBox, dragBox, fromPoints, hitTest, iou, newId, padBox, scaleBox, toPixelRect, type Box, type Handle } from './lib/boxes';
import { cleanBytes, MIME } from './lib/clean';
import { cleanName, formatBytes, uniqueNames } from './lib/filename';
import { diffReports, inspect, mapLink, privacyFindings, revealChips, type Report } from './lib/inspect';
import { applyEffect, type Effect } from './lib/redact';

// ------------------------------------------------------------------ state

interface Cleaned {
  blob: Blob;
  name: string;
  report: Report;
  removed: string[];
  reencoded: boolean;
}

interface Item {
  id: string;
  file: File;
  bytes: Uint8Array;
  report: Report;
  thumbUrl?: string;
  boxes: Box[];
  bitmap?: ImageBitmap | null;
  cleaned?: Cleaned;
  error?: string;
  busy?: boolean;
}

const items: Item[] = [];
let selectedId: string | null = null;
let selectedBox: string | null = null;
const settings = { effect: 'blur' as Effect, strength: 8 };

// ------------------------------------------------------------------ dom helpers

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

type Child = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean | ((e: Event) => void)> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') node.addEventListener(k.replace(/^on/, ''), v);
    else if (typeof v === 'boolean') {
      if (v) node.setAttribute(k, '');
    } else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

const drop = $('drop');
const fileInput = $<HTMLInputElement>('file');
const workspace = $('workspace');
const rows = $('rows');
const detail = $('detail');
const preview = $<HTMLCanvasElement>('preview');
const overlay = $('overlay');
const optColor = $<HTMLInputElement>('opt-color');
const optRotate = $<HTMLInputElement>('opt-rotate');

// ------------------------------------------------------------------ adding files

async function addFiles(files: Iterable<File>) {
  const list = [...files].filter((f) => f.size > 0);
  if (!list.length) return;
  for (const file of list) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const report = inspect(bytes);
    const item: Item = { id: newId(), file, bytes, report, boxes: [] };
    if (report.format === 'jpeg' || report.format === 'png' || report.format === 'webp') item.thumbUrl = URL.createObjectURL(file);
    if (report.format === 'unknown') item.error = 'Not a supported image (JPEG, PNG, WebP or HEIC).';
    items.push(item);
  }
  workspace.hidden = false;
  drop.classList.add('compact');
  renderRows();
  if (!selectedId || !items.some((i) => i.id === selectedId)) select(items.find((i) => !i.error)?.id ?? items[0].id);
}

drop.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('#sample')) return;
  fileInput.click();
});
drop.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target === drop) {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener('change', () => {
  if (fileInput.files) addFiles(fileInput.files);
  fileInput.value = '';
});
for (const t of [drop, document.body]) {
  t.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  t.addEventListener('dragleave', (e) => {
    if (e.target === drop || e.target === document.body) drop.classList.remove('over');
  });
  t.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    drop.classList.remove('over');
    const files = (e as DragEvent).dataTransfer?.files;
    if (files) addFiles(files);
  });
}
window.addEventListener('paste', (e) => {
  const files = e.clipboardData?.files;
  if (files && files.length) addFiles(files);
});

$('sample').addEventListener('click', async (e) => {
  e.stopPropagation();
  const res = await fetch('./sample.jpg');
  const blob = await res.blob();
  addFiles([new File([blob], 'sample-holiday.jpg', { type: 'image/jpeg', lastModified: Date.UTC(2026, 2, 14) })]);
});

// ------------------------------------------------------------------ table

function statusOf(item: Item): { text: string; cls: string } {
  if (item.error) return { text: item.error, cls: 'bad' };
  if (item.busy) return { text: 'Cleaning…', cls: 'busy' };
  if (item.cleaned) {
    const n = item.cleaned.removed.length;
    return { text: `Clean · ${n} block${n === 1 ? '' : 's'} removed${item.cleaned.reencoded ? ' · re-encoded' : ' · lossless'}`, cls: 'ok' };
  }
  if (item.report.format === 'heic') return { text: 'Needs conversion to JPEG', cls: 'warn' };
  if (item.report.error) return { text: `Could not fully read: ${item.report.error}`, cls: 'warn' };
  const n = privacyFindings(item.report).length;
  return n ? { text: `${n} item${n === 1 ? '' : 's'} found`, cls: 'warn' } : { text: 'No hidden metadata found', cls: 'ok' };
}

function renderRows() {
  rows.replaceChildren(
    ...items.map((item) => {
      const chips = revealChips(item.report);
      const st = statusOf(item);
      const thumb = item.thumbUrl ? el('img', { src: item.thumbUrl, alt: '', loading: 'lazy' }) : el('span', { class: 'thumb-ph' }, item.report.format.toUpperCase());
      const tr = el(
        'tr',
        { class: item.id === selectedId ? 'selected' : '', 'data-id': item.id },
        el(
          'td',
          { class: 'name-cell' },
          el('span', { class: 'thumb' }, thumb),
          el('span', { class: 'name-wrap' }, el('span', { class: 'fname', title: item.file.name }, item.file.name), el('span', { class: 'muted small' }, `${item.report.format.toUpperCase()} · ${formatBytes(item.file.size)}${item.boxes.length ? ` · ${item.boxes.length} area${item.boxes.length === 1 ? '' : 's'} covered` : ''}`)),
        ),
        el('td', { class: 'chips-cell' }, ...(chips.length ? chips.map((c) => el('span', { class: `chip ${c === 'Location' || c === 'Serial no.' || c === 'Name' || c === 'HEIC' ? 'chip-high' : ''}` }, c)) : [el('span', { class: 'muted small' }, 'Nothing personal')])),
        el('td', {}, el('span', { class: `status ${st.cls}` }, st.text)),
        el(
          'td',
          { class: 'act-cell' },
          el('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => select(item.id) }, 'Review'),
          item.cleaned ? el('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => download(item.cleaned!.blob, item.cleaned!.name), 'aria-label': `Download ${item.cleaned.name}` }, 'Download') : null,
        ),
      );
      tr.addEventListener('click', (e) => {
        if (!(e.target as HTMLElement).closest('button')) select(item.id);
      });
      return tr;
    }),
  );
  $<HTMLButtonElement>('zip').disabled = !items.some((i) => i.cleaned);
}

// ------------------------------------------------------------------ detail

const current = () => items.find((i) => i.id === selectedId);

async function select(id: string) {
  selectedId = id;
  selectedBox = null;
  renderRows();
  const item = current();
  if (!item) return;
  detail.hidden = false;
  $('detail-name').textContent = item.file.name;
  renderReveals(item);
  renderDiff(item);
  $('detect-status').textContent = '';
  if (item.bitmap === undefined) {
    try {
      item.bitmap = await createImageBitmap(item.file);
    } catch {
      item.bitmap = null;
    }
  }
  if (selectedId !== id) return;
  const editorPanel = document.querySelector('.editor-panel') as HTMLElement;
  editorPanel.classList.toggle('no-image', !item.bitmap);
  $('detail-dims').textContent = item.bitmap ? `${item.bitmap.width} × ${item.bitmap.height}` : '';
  if (!item.bitmap) {
    $('detect-status').textContent = item.report.format === 'heic' ? 'This browser cannot open HEIC photos. Convert to JPEG first (on iPhone: Settings, Camera, Formats, Most Compatible), or try Safari.' : 'This browser cannot display this image.';
  }
  drawPreview();
  renderBoxes();
}

function renderReveals(item: Item) {
  const r = item.report;
  const box = $('reveals');
  const nodes: Node[] = [];
  const findings = privacyFindings(r);
  if (r.gps) {
    const g = r.gps;
    nodes.push(
      el(
        'div',
        { class: 'gps-card' },
        el('div', { class: 'gps-icon', 'aria-hidden': 'true' }, '⌖'),
        el(
          'div',
          {},
          el('strong', {}, 'This photo shows where it was taken'),
          el('div', { class: 'coords', id: 'gps-coords' }, `${g.lat.toFixed(6)}, ${g.lon.toFixed(6)}`),
          el('a', { href: mapLink(g), target: '_blank', rel: 'noopener noreferrer' }, 'Open in OpenStreetMap ↗'),
          el('div', { class: 'muted small' }, 'Opening the map sends these coordinates to openstreetmap.org. Photo Scrub itself never contacts any site.'),
        ),
      ),
    );
  }
  if (findings.length) {
    nodes.push(
      el(
        'dl',
        { class: 'facts-list' },
        ...findings
          .filter((f) => f.id !== 'gps')
          .flatMap((f) => [el('dt', {}, el('span', { class: `dot ${f.severity}`, title: `${f.severity} sensitivity` }), f.label), el('dd', {}, f.value)]),
      ),
    );
  } else if (!r.error) {
    nodes.push(el('p', { class: 'empty' }, 'No hidden metadata found. Still check what is visible in the picture itself.'));
  }
  if (r.thumbnail) {
    const url = URL.createObjectURL(new Blob([r.thumbnail.slice().buffer as ArrayBuffer], { type: 'image/jpeg' }));
    nodes.push(el('figure', { class: 'embedded-thumb' }, el('img', { src: url, alt: 'Hidden preview image stored inside the file' }), el('figcaption', {}, 'This hidden preview is stored inside the file. Editors do not always update it after cropping.')));
  }
  if (r.orientation && r.orientation !== 1) {
    nodes.push(el('p', { class: 'note' }, 'This photo is stored sideways and relies on a rotation flag, which cleaning removes. Turn on "Fix rotation" to save it upright (this re-encodes the image).'));
  }
  if (r.format === 'heic') {
    nodes.push(el('p', { class: 'note' }, 'HEIC files hold the same EXIF and GPS data as JPEGs. Cleaning converts it to a JPEG drawn from the decoded pixels, so no metadata is carried over. This needs a browser that can open HEIC (for example Safari).'));
  }
  if (r.error) nodes.push(el('p', { class: 'note' }, `Part of this file could not be read (${r.error}). Cleaning may fail; re-saving it in another app first can help.`));
  if (r.blocks.length) nodes.push(el('details', { class: 'tech' }, el('summary', {}, 'Technical blocks in file'), el('p', { class: 'mono small' }, [...new Set(r.blocks)].join(' · '))));
  box.replaceChildren(...nodes);
}

function renderDiff(item: Item) {
  const panel = $('diff-panel');
  if (!item.cleaned) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const diff = diffReports(item.report, item.cleaned.report);
  const removed = diff.filter((d) => d.after === null).length;
  $('diff-sum').textContent = `${removed} of ${diff.length} removed`;
  $('diff').replaceChildren(
    diff.length
      ? el(
          'table',
          { class: 'diff' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Item'), el('th', {}, 'Before'), el('th', {}, 'After'))),
          el(
            'tbody',
            {},
            ...diff.map((d) =>
              el(
                'tr',
                {},
                el('td', {}, d.label),
                el('td', { class: 'before' }, d.before),
                el('td', { class: d.after === null ? 'gone' : 'kept' }, d.after === null ? 'Removed' : d.id === 'icc' ? 'Kept (colours)' : d.after),
              ),
            ),
          ),
        )
      : el('p', { class: 'empty' }, 'There was nothing to remove.'),
    el('p', { class: 'muted small', id: 'clean-summary' }, `${item.cleaned.name} · ${formatBytes(item.cleaned.blob.size)} · ${item.cleaned.reencoded ? 're-encoded because areas were covered or rotation was fixed' : 'image data unchanged (lossless)'}`),
  );
  $<HTMLButtonElement>('download-one').onclick = () => download(item.cleaned!.blob, item.cleaned!.name);
}

// ------------------------------------------------------------------ preview + boxes

let previewScale = 1; // preview canvas px per image px
let raf = 0;

function drawPreview() {
  const item = current();
  if (!item?.bitmap) {
    preview.width = 0;
    preview.height = 0;
    return;
  }
  const bm = item.bitmap;
  previewScale = Math.min(1, 1400 / Math.max(bm.width, bm.height));
  preview.width = Math.round(bm.width * previewScale);
  preview.height = Math.round(bm.height * previewScale);
  const ctx = preview.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bm, 0, 0, preview.width, preview.height);
  if (item.boxes.length) {
    const img = ctx.getImageData(0, 0, preview.width, preview.height);
    for (const b of item.boxes) applyEffect(img, toPixelRect(scaleBox(b, previewScale), preview.width, preview.height), { effect: settings.effect, strength: settings.strength });
    ctx.putImageData(img, 0, 0);
  }
}

function schedulePreview() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(drawPreview);
}

/** Screen px per image px for the overlay. */
const displayScale = () => {
  const item = current();
  return item?.bitmap ? preview.clientWidth / item.bitmap.width : 1;
};

function renderBoxes() {
  const item = current();
  const s = displayScale();
  overlay.replaceChildren(
    ...(item?.bitmap
      ? item.boxes.map((b) =>
          el(
            'div',
            { class: `rbox ${b.id === selectedBox ? 'sel' : ''} ${b.source}`, style: `left:${b.x * s}px;top:${b.y * s}px;width:${b.w * s}px;height:${b.h * s}px` },
            ...(['nw', 'ne', 'sw', 'se'] as const).map((h) => el('span', { class: `hdl ${h}` })),
            b.source === 'detected' ? el('span', { class: 'tag' }, 'face') : null,
          ),
        )
      : []),
  );
  $<HTMLButtonElement>('del-box').disabled = !selectedBox;
  $<HTMLButtonElement>('clear-boxes').disabled = !item?.boxes.length;
}

function boxesChanged() {
  const item = current();
  if (item?.cleaned) {
    item.cleaned = undefined; // must re-clean with the new redactions
    renderDiff(item);
  }
  renderBoxes();
  schedulePreview();
  renderRows();
}

let drag: { mode: 'draw' | Handle; startX: number; startY: number; orig?: Box; id?: string } | null = null;

function toImage(e: PointerEvent) {
  const rect = overlay.getBoundingClientRect();
  const s = displayScale();
  return { x: (e.clientX - rect.left) / s, y: (e.clientY - rect.top) / s };
}

overlay.addEventListener('pointerdown', (e) => {
  const item = current();
  if (!item?.bitmap) return;
  e.preventDefault();
  try {
    overlay.setPointerCapture(e.pointerId);
  } catch {
    /* synthetic or already-released pointer */
  }
  const p = toImage(e);
  const tol = (e.pointerType === 'touch' ? 18 : 9) / displayScale();
  // Selected box gets first pick, then the most recently drawn (topmost).
  const others = item.boxes.filter((b) => b.id !== selectedBox).reverse();
  const sel = item.boxes.find((b) => b.id === selectedBox);
  for (const b of sel ? [sel, ...others] : others) {
    const h = hitTest(b, p.x, p.y, tol);
    if (h) {
      selectedBox = b.id;
      drag = { mode: h, startX: p.x, startY: p.y, orig: { ...b }, id: b.id };
      renderBoxes();
      return;
    }
  }
  const box: Box = { id: newId(), x: p.x, y: p.y, w: 0, h: 0, source: 'manual' };
  item.boxes.push(box);
  selectedBox = box.id;
  drag = { mode: 'draw', startX: p.x, startY: p.y, id: box.id };
  renderBoxes();
});

overlay.addEventListener('pointermove', (e) => {
  const item = current();
  if (!item?.bitmap) return;
  const p = toImage(e);
  const W = item.bitmap.width;
  const H = item.bitmap.height;
  if (!drag) {
    const tol = 9 / displayScale();
    let cursor = 'crosshair';
    for (const b of item.boxes) {
      const h = hitTest(b, p.x, p.y, tol);
      if (h) cursor = h === 'move' ? 'move' : `${h}-resize`;
    }
    overlay.style.cursor = cursor;
    return;
  }
  const idx = item.boxes.findIndex((b) => b.id === drag!.id);
  if (idx < 0) return;
  if (drag.mode === 'draw') {
    item.boxes[idx] = { ...item.boxes[idx], ...fromPoints(drag.startX, drag.startY, p.x, p.y, W, H) };
  } else if (drag.orig) {
    item.boxes[idx] = dragBox(drag.orig, drag.mode, p.x - drag.startX, p.y - drag.startY, W, H);
  }
  renderBoxes();
  schedulePreview();
});

function endDrag() {
  const item = current();
  if (!drag || !item) return;
  if (drag.mode === 'draw') {
    const b = item.boxes.find((x) => x.id === drag!.id);
    const minPx = 6 / displayScale();
    if (b && (b.w < minPx || b.h < minPx)) {
      item.boxes = item.boxes.filter((x) => x.id !== b.id);
      selectedBox = null;
    }
  }
  drag = null;
  boxesChanged();
}
overlay.addEventListener('pointerup', endDrag);
overlay.addEventListener('pointercancel', endDrag);

window.addEventListener('keydown', (e) => {
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedBox && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
    e.preventDefault();
    deleteSelected();
  }
});

function deleteSelected() {
  const item = current();
  if (!item || !selectedBox) return;
  item.boxes = item.boxes.filter((b) => b.id !== selectedBox);
  selectedBox = null;
  boxesChanged();
}

$('del-box').addEventListener('click', deleteSelected);
$('clear-boxes').addEventListener('click', () => {
  const item = current();
  if (!item) return;
  item.boxes = [];
  selectedBox = null;
  boxesChanged();
});
$('add-box').addEventListener('click', () => {
  const item = current();
  if (!item?.bitmap) return;
  const W = item.bitmap.width;
  const H = item.bitmap.height;
  const s = Math.min(W, H) * 0.25;
  const box: Box = { id: newId(), ...clampBox({ x: W / 2 - s / 2, y: H / 2 - s / 2, w: s, h: s }, W, H), source: 'manual' };
  item.boxes.push(box);
  selectedBox = box.id;
  boxesChanged();
});

const effectSel = $<HTMLSelectElement>('effect');
const strength = $<HTMLInputElement>('strength');
effectSel.addEventListener('change', () => {
  settings.effect = effectSel.value as Effect;
  $('strength-field').classList.toggle('disabled', settings.effect === 'solid');
  strength.disabled = settings.effect === 'solid';
  invalidateAllRedacted();
  schedulePreview();
});
strength.addEventListener('input', () => {
  settings.strength = Number(strength.value);
  $('strength-val').textContent = strength.value;
  invalidateAllRedacted();
  schedulePreview();
});

function invalidateAllRedacted() {
  let changed = false;
  for (const i of items) if (i.cleaned && i.boxes.length) (i.cleaned = undefined), (changed = true);
  if (changed) {
    renderRows();
    const item = current();
    if (item) renderDiff(item);
  }
}
for (const opt of [optColor, optRotate]) {
  opt.addEventListener('change', () => {
    for (const i of items) i.cleaned = undefined;
    renderRows();
    const item = current();
    if (item) renderDiff(item);
  });
}

new ResizeObserver(() => renderBoxes()).observe(preview);

$('detect').addEventListener('click', async () => {
  const item = current();
  const status = $('detect-status');
  if (!item?.bitmap) return;
  const btn = $<HTMLButtonElement>('detect');
  btn.disabled = true;
  status.textContent = 'Loading the face finder (about 11 MB, once per visit)…';
  try {
    const { detectFaces } = await import('./detect');
    status.textContent = 'Looking for faces…';
    const W = item.bitmap.width;
    const H = item.bitmap.height;
    const faces = await detectFaces(item.bitmap, W, H);
    let added = 0;
    for (const f of faces) {
      const padded = padBox({ x: f.x, y: f.y, w: f.w, h: f.h }, 0.25, W, H);
      // Faces include hair and forehead above the detector's tight box.
      const grown = clampBox({ ...padded, y: padded.y - padded.h * 0.1, h: padded.h * 1.1 }, W, H);
      if (item.boxes.some((b) => iou(b, grown) > 0.3)) continue;
      item.boxes.push({ id: newId(), ...grown, source: 'detected' });
      added++;
    }
    status.textContent = faces.length
      ? `Found ${faces.length} face${faces.length === 1 ? '' : 's'}${added < faces.length ? ` (${faces.length - added} already covered)` : ''}. Check the photo for any it missed.`
      : 'No faces found. The finder can miss small, turned or partly hidden faces, so draw boxes yourself if needed.';
    boxesChanged();
  } catch (err) {
    console.warn('Face detection unavailable', err);
    status.textContent = 'The face finder could not load in this browser. You can still draw boxes by hand.';
  } finally {
    btn.disabled = false;
  }
});

// ------------------------------------------------------------------ cleaning

async function canvasEncode(item: Item, bitmap: ImageBitmap, mime: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  if (item.boxes.length) {
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (const b of item.boxes) applyEffect(img, toPixelRect(b, canvas.width, canvas.height), { effect: settings.effect, strength: settings.strength });
    ctx.putImageData(img, 0, 0);
  }
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, mime, 0.92));
  if (!blob) throw new Error('Could not encode the image');
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type || mime };
}

async function cleanItem(item: Item) {
  if (item.error && item.report.format === 'unknown') return;
  item.busy = true;
  item.error = undefined;
  renderRows();
  try {
    const fmt = item.report.format;
    const needsPixels = fmt === 'heic' || item.boxes.length > 0 || (optRotate.checked && (item.report.orientation ?? 1) !== 1);
    let bytes: Uint8Array;
    let removed: string[];
    let reencoded = false;
    if (needsPixels) {
      if (item.bitmap === undefined) {
        try {
          item.bitmap = await createImageBitmap(item.file);
        } catch {
          item.bitmap = null;
        }
      }
      if (!item.bitmap) throw new Error(fmt === 'heic' ? 'This browser cannot open HEIC. Convert to JPEG first.' : 'This browser cannot decode the image.');
      const enc = await canvasEncode(item, item.bitmap, fmt === 'heic' ? 'image/jpeg' : MIME[fmt]);
      // Belt and braces: browsers do not write metadata from canvas, but strip anyway.
      const res = cleanBytes(enc.bytes, { keepColor: false });
      bytes = res.bytes;
      removed = [...new Set(item.report.blocks)].filter((b) => b !== 'JFIF');
      reencoded = true;
    } else {
      const res = cleanBytes(item.bytes, { keepColor: optColor.checked });
      bytes = res.bytes;
      removed = res.removed;
    }
    const report = inspect(bytes);
    const outFmt = report.format;
    item.cleaned = { blob: new Blob([bytes.slice().buffer as ArrayBuffer], { type: MIME[outFmt] ?? 'application/octet-stream' }), name: cleanName(item.file.name, outFmt), report, removed, reencoded };
  } catch (err) {
    item.error = err instanceof Error ? err.message : String(err);
  } finally {
    item.busy = false;
  }
}

$('clean-all').addEventListener('click', async () => {
  const btn = $<HTMLButtonElement>('clean-all');
  btn.disabled = true;
  for (const item of items) if (!item.cleaned) await cleanItem(item);
  btn.disabled = false;
  renderRows();
  const item = current();
  if (item) renderDiff(item);
  const done = items.filter((i) => i.cleaned);
  if (done.length === 1 && items.length === 1) $('diff-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

$('zip').addEventListener('click', async () => {
  const done = items.filter((i) => i.cleaned);
  if (!done.length) return;
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const names = uniqueNames(done.map((i) => i.cleaned!.name));
  done.forEach((i, n) => zip.file(names[n], i.cleaned!.blob, { date: new Date(2000, 0, 1) }));
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  download(blob, 'photos-clean.zip');
});

$('clear').addEventListener('click', () => {
  for (const i of items) {
    if (i.thumbUrl) URL.revokeObjectURL(i.thumbUrl);
    i.bitmap?.close?.();
  }
  items.length = 0;
  selectedId = null;
  workspace.hidden = true;
  detail.hidden = true;
  drop.classList.remove('compact');
  rows.replaceChildren();
});

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
