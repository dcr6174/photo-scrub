import './style.css';
import { clampBox, dragBox, fromPoints, hitTest, iou, newId, padBox, scaleBox, toPixelRect, type Box, type Handle } from './lib/boxes';
import { cleanBytes, MIME } from './lib/clean';
import { cleanName, formatBytes, uniqueNames } from './lib/filename';
import { diffReports, inspect, mapLink, privacyFindings, revealChips, type Report } from './lib/inspect';
import { applyEffect, type Effect } from './lib/redact';
import { verdictOf } from './lib/verdict';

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
let redactOpen = false;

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

const ICONS = {
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
  check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  tick: '<path d="M20 6 9 17l-5-5"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  x: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  loader: '<path d="M21 12a9 9 0 1 1-6.2-8.6"/>',
};

/** Inline stroke icon (static markup from the table above). */
function icon(name: keyof typeof ICONS, cls = 'i'): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name];
  return svg;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const intro = $('intro');
const facts = $('facts');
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
  intro.hidden = true;
  facts.hidden = true;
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
    document.body.classList.add('dragging');
  });
  t.addEventListener('dragleave', (e) => {
    if (e.target === drop || e.target === document.body || !(e as DragEvent).relatedTarget) {
      drop.classList.remove('over');
      document.body.classList.remove('dragging');
    }
  });
  t.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    drop.classList.remove('over');
    document.body.classList.remove('dragging');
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

$('add-more').addEventListener('click', () => fileInput.click());

const optionsBtn = $('options-toggle');
optionsBtn.addEventListener('click', () => setOptions($('options').hidden));
function setOptions(open: boolean) {
  $('options').hidden = !open;
  optionsBtn.setAttribute('aria-expanded', String(open));
}

// ------------------------------------------------------------------ list (batch)

const HIGH_CHIPS = new Set(['Location', 'Serial no.', 'Name', 'HEIC']);

function chipsFor(item: Item, max: number): HTMLElement[] {
  if (item.busy) return [el('span', { class: 'chip' }, icon('loader', 'i spin'), 'Cleaning…')];
  if (item.cleaned) return [el('span', { class: 'chip chip-ok' }, icon('tick'), item.cleaned.reencoded ? 'Clean · re-encoded' : 'Clean')];
  if (item.error) return [el('span', { class: 'chip chip-bad', title: item.error }, item.report.format === 'unknown' ? 'Not supported' : 'Could not clean')];
  if (item.report.format === 'heic') return [el('span', { class: 'chip chip-high' }, 'HEIC · needs converting')];
  const chips = revealChips(item.report);
  if (!chips.length) return [el('span', { class: 'chip chip-ok' }, icon('tick'), 'Nothing found')];
  const shown = chips.slice(0, max).map((c) => el('span', { class: `chip ${HIGH_CHIPS.has(c) ? 'chip-high' : ''}` }, c));
  if (chips.length > max) shown.push(el('span', { class: 'chip chip-more', title: chips.slice(max).join(', ') }, `+${chips.length - max}`));
  return shown;
}

function renderRows() {
  const batch = items.length > 1;
  workspace.classList.toggle('is-batch', batch);
  $('batch').hidden = !batch;
  rows.replaceChildren(
    ...items.map((item) => {
      const selected = item.id === selectedId;
      const thumb = item.thumbUrl ? el('img', { src: item.thumbUrl, alt: '', loading: 'lazy' }) : el('span', { class: 'thumb-ph' }, item.report.format === 'unknown' ? '?' : item.report.format.toUpperCase());
      const meta = `${item.report.format === 'unknown' ? 'Unknown' : item.report.format.toUpperCase()} · ${formatBytes(item.file.size)}${item.boxes.length ? ` · ${plural(item.boxes.length, 'area')} covered` : ''}`;
      return el(
        'li',
        { class: `row${selected ? ' selected' : ''}`, 'data-id': item.id },
        el(
          'button',
          { type: 'button', class: 'row-main', 'aria-current': selected ? 'true' : false, onclick: () => select(item.id) },
          el('span', { class: 'thumb' }, thumb),
          el('span', { class: 'row-text' }, el('span', { class: 'fname', title: item.file.name }, item.file.name), el('span', { class: 'row-meta' }, meta)),
        ),
        el('div', { class: 'row-chips' }, ...chipsFor(item, 3)),
        el(
          'div',
          { class: 'row-act' },
          item.cleaned
            ? el('button', { type: 'button', class: 'btn btn-ghost btn-small btn-icon', onclick: () => download(item.cleaned!.blob, item.cleaned!.name), 'aria-label': `Download ${item.cleaned.name}`, title: 'Download' }, icon('download'))
            : null,
        ),
      );
    }),
  );

  const usable = items.filter((i) => i.report.format !== 'unknown');
  const cleanedN = items.filter((i) => i.cleaned).length;
  const allClean = usable.length > 0 && usable.every((i) => i.cleaned);
  const zip = $<HTMLButtonElement>('zip');
  const cleanAll = $<HTMLButtonElement>('clean-all');
  zip.disabled = !cleanedN;
  zip.className = `btn ${allClean ? 'btn-primary' : 'btn-ghost'}`;
  cleanAll.hidden = allClean;
  $('batch-title').textContent = plural(items.length, 'photo');
  const withFindings = usable.filter((i) => privacyFindings(i.report).length).length;
  const withLoc = usable.filter((i) => i.report.gps || i.report.format === 'heic').length;
  const parts = allClean
    ? ['All clean. Download them as a ZIP or one by one.']
    : [`${withFindings} of ${items.length} have hidden details`, withLoc ? `${withLoc} show${withLoc === 1 ? 's' : ''} a location` : '', cleanedN ? `${cleanedN} cleaned` : ''].filter(Boolean);
  $('batch-sum').textContent = parts.join(' · ');

  const item = current();
  if (item) {
    renderVerdict(item);
    renderDiff(item);
  }
}

// ------------------------------------------------------------------ verdict

function renderVerdict(item: Item) {
  const batch = items.length > 1;
  const v = verdictOf(item.report);
  let tone: string = v.tone;
  let title = v.title;
  let sub = v.sub;
  if (item.cleaned) {
    const c = item.cleaned;
    const ids = new Set(privacyFindings(item.report).map((f) => f.id));
    const removed = diffReports(item.report, c.report).filter((d) => d.after === null && ids.has(d.id)).length;
    tone = 'ok';
    title = removed ? `Clean. ${plural(removed, 'hidden detail')} removed` : 'Clean. There was nothing to remove';
    sub = `Saved as ${c.name} · ${formatBytes(c.blob.size)} · ${c.reencoded ? 're-encoded' : 'image data unchanged'}`;
  } else if (item.error && item.report.format !== 'unknown') {
    tone = 'error';
    title = 'This photo could not be cleaned';
    sub = item.error;
  }
  const card = $('verdict');
  card.dataset.tone = tone;
  const iconName = tone === 'ok' ? 'check' : tone === 'error' ? 'x' : tone === 'medium' ? 'info' : item.report.gps && tone === 'high' ? 'pin' : 'alert';
  $('verdict-icon').replaceChildren(icon(iconName));
  $('verdict-title').textContent = title;
  $('verdict-sub').textContent = sub;
  const chipList = $('verdict-chips');
  const showChips = !item.cleaned && !item.error && v.count > 0;
  chipList.hidden = !showChips;
  chipList.replaceChildren(...(showChips ? chipsFor(item, 5).map((c) => el('li', {}, c)) : []));

  const note = $('verdict-note');
  const sideways = !item.cleaned && (item.report.orientation ?? 1) !== 1 && !optRotate.checked;
  note.hidden = !sideways;

  const btn = $<HTMLButtonElement>('clean-one');
  const primary = !batch && !item.cleaned;
  btn.className = `btn ${primary ? 'btn-primary' : 'btn-ghost'} btn-lg wide`;
  btn.disabled = !!item.busy || item.report.format === 'unknown';
  btn.hidden = item.report.format === 'unknown';
  $('clean-one-label').textContent = item.busy ? 'Cleaning…' : item.cleaned ? (batch ? 'Download this photo' : 'Download again') : batch ? 'Clean & download this photo' : 'Clean & download';

  const n = privacyFindings(item.report).length;
  $('details-count').textContent = n ? String(n) : '';
  $('details').hidden = item.report.format === 'unknown';
  updateRedactToggle(item);
}

function updateRedactToggle(item: Item) {
  const t = $<HTMLButtonElement>('redact-toggle');
  t.hidden = item.bitmap === null || item.report.format === 'unknown';
  t.setAttribute('aria-expanded', String(redactOpen));
  t.classList.toggle('active', redactOpen);
  $('redact-label').textContent = redactOpen ? 'Done covering' : item.boxes.length ? `Cover faces & plates (${item.boxes.length})` : 'Cover faces & plates';
}

function setRedact(open: boolean) {
  redactOpen = open;
  $('redact-bar').hidden = !open;
  $('redact-foot').hidden = !open;
  overlay.classList.toggle('active', open);
  if (!open) {
    selectedBox = null;
    renderBoxes();
  }
  const item = current();
  if (item) updateRedactToggle(item);
}

$('redact-toggle').addEventListener('click', () => {
  setRedact(!redactOpen);
  if (redactOpen && window.matchMedia('(max-width: 900px)').matches) $('editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('verdict-fix').addEventListener('click', () => {
  setOptions(true);
  optRotate.focus();
  $('options').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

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
  $('detail-dims').textContent = '';
  renderReveals(item);
  renderVerdict(item);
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
  const msg = $('stage-msg');
  msg.hidden = !!item.bitmap;
  msg.textContent = item.bitmap
    ? ''
    : item.report.format === 'heic'
      ? 'This browser cannot show HEIC photos. Convert to JPEG first (on iPhone: Settings, Camera, Formats, Most Compatible), or try Safari.'
      : item.report.format === 'unknown'
        ? 'This file is not a JPEG, PNG, WebP or HEIC photo.'
        : 'This browser cannot display this image.';
  if (!item.bitmap && redactOpen) setRedact(false);
  updateRedactToggle(item);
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
        el('div', { class: 'gps-icon' }, icon('pin')),
        el(
          'div',
          {},
          el('strong', {}, 'This photo shows where it was taken'),
          el('div', { class: 'coords', id: 'gps-coords' }, `${g.lat.toFixed(6)}, ${g.lon.toFixed(6)}`),
          el('a', { href: mapLink(g), target: '_blank', rel: 'noopener noreferrer' }, 'Open in OpenStreetMap ↗'),
          el('div', { class: 'gps-fine' }, 'Opening the map sends these coordinates to openstreetmap.org. Photo Scrub itself never contacts any site.'),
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
    el('p', { class: 'muted small diff-file' }, `${item.cleaned.name} · ${formatBytes(item.cleaned.blob.size)} · ${item.cleaned.reencoded ? 're-encoded because areas were covered or rotation was fixed' : 'image data unchanged (lossless)'}`),
  );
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
  if (item?.cleaned) item.cleaned = undefined; // must re-clean with the new redactions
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
  if (!item?.bitmap || !redactOpen) return;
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
    if (!redactOpen) {
      overlay.style.cursor = '';
      return;
    }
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
  if (changed) renderRows();
}
for (const opt of [optColor, optRotate]) {
  opt.addEventListener('change', () => {
    for (const i of items) i.cleaned = undefined;
    renderRows();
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
});

$('clean-one').addEventListener('click', async () => {
  const item = current();
  if (!item || item.busy) return;
  if (!item.cleaned) {
    await cleanItem(item);
    renderRows();
  }
  if (item.cleaned) download(item.cleaned.blob, item.cleaned.name);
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
  intro.hidden = false;
  facts.hidden = false;
  setRedact(false);
  setOptions(false);
  rows.replaceChildren();
  drop.focus();
});

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
