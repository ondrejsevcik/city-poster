/**
 * Interactive poster picker.
 *
 * The preview is the real thing: it imports the same geometry, styles, and
 * render modules the CLI uses, so what you frame is what the export produces.
 * There is exactly one renderer of record.
 *
 * The only concession to interactivity is layer detail — see `previewLayers`.
 */

import { toFeatureGroups } from '../src/geometry.js';
import { STYLES, getStyle } from '../src/styles.js';
import { renderPoster, getPaperSize, formatCoord, PAPER_SIZES } from '../src/render.js';
import { exportRaster } from './export.js';

// ---------------------------------------------------------------- state

const state = {
  city: null,          // slug
  record: null,        // loaded city data
  center: [0, 0],      // [lat, lon]
  span: 0.055,         // degrees of latitude — the crop height
  style: 'nordic',
  size: '50x70',
  layers: { building: false, path: false, green: true, rail: true },
  frame: true,
  coords: true,
  fade: 0.18,
  title: '',
  subtitle: '',
};

const $ = (id) => document.getElementById(id);
const posterEl = $('poster');
const statusEl = $('status');

// ---------------------------------------------------------------- helpers

/**
 * The map viewport's aspect ratio for a given paper size.
 *
 * This mirrors the layout arithmetic in render.js. It has to match exactly, or
 * dragging would move the map by a slightly wrong amount and the exported crop
 * would differ from the previewed one.
 */
function mapAspectFor(sizeName) {
  const [W, H] = getPaperSize(sizeName);
  const m = W * 0.06;
  const titleBlockH = W * 0.098 * 1.05 + W * 0.036 * 2.5 + W * 0.026 * 2.4;
  return {
    aspect: (W - m * 2) / (H - m * 2 - titleBlockH),
    W, H, m,
    mapW: W - m * 2,
    mapH: H - m * 2 - titleBlockH,
  };
}

/** Current crop as [south, west, north, east]. */
function currentBbox() {
  const { aspect } = mapAspectFor(state.size);
  const [lat, lon] = state.center;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const lonSpan = (state.span * aspect) / cosLat;
  return [
    lat - state.span / 2,
    lon - lonSpan / 2,
    lat + state.span / 2,
    lon + lonSpan / 2,
  ];
}

/**
 * Keep the crop inside the downloaded area, so nobody frames an empty corner.
 * At the widest zoom the crop fills the area in one direction exactly.
 */
function clampView() {
  const [south, west, north, east] = state.record.bbox;
  const { aspect } = mapAspectFor(state.size);
  const cosLat = Math.cos((state.center[0] * Math.PI) / 180);

  const maxSpan = Math.min(north - south, ((east - west) * cosLat) / aspect);
  state.span = Math.min(maxSpan, Math.max(0.004, state.span));

  const halfLat = state.span / 2;
  const halfLon = (state.span * aspect) / cosLat / 2;
  const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
  state.center = [
    clamp(state.center[0], south + halfLat, north - halfLat),
    clamp(state.center[1], west + halfLon, east - halfLon),
  ];
}

/** Layers to draw, given the checkboxes. */
function activeLayers() {
  const base = ['motorway', 'primary', 'secondary', 'minor', 'water', 'waterway'];
  if (state.layers.green) base.push('green');
  if (state.layers.rail) base.push('rail');
  if (state.layers.path) base.push('path');
  if (state.layers.building) base.push('building');
  return base;
}

// ---------------------------------------------------------------- rendering

let renderTimer = null;
let lastRenderMs = 0;

/**
 * Render the poster into the DOM.
 *
 * Feature grouping is the expensive step (it walks every element), so we cache
 * it and only recompute when the crop or layer set actually changes — not on
 * every style tweak.
 */
let cachedGroups = null;
let cachedKey = '';
let currentSvg = '';

function renderNow() {
  if (!state.record) return;
  const t0 = performance.now();

  clampView();
  const bbox = currentBbox();
  const layers = activeLayers();

  // Grouping depends on the crop only through maxAreaSpan, so key on that plus
  // the layer set rather than the exact bbox — panning then reuses the cache.
  const bboxSpan = (bbox[2] - bbox[0]) + (bbox[3] - bbox[1]);
  const key = `${state.city}|${bboxSpan.toFixed(4)}|${layers.join(',')}`;
  if (key !== cachedKey) {
    cachedGroups = toFeatureGroups(state.record.elements, {
      maxAreaSpan: bboxSpan * 1.5,
      bbox: state.record.bbox,
    });
    cachedKey = key;
  }

  currentSvg = renderPoster({
    featureGroups: cachedGroups,
    bbox,
    style: getStyle(state.style),
    size: getPaperSize(state.size),
    title: state.title || state.record.place.split(',')[0].trim(),
    subtitle: state.subtitle || (state.record.place.includes(',')
      ? state.record.place.split(',').pop().trim()
      : null),
    coordsLabel: state.coords
      ? `${formatCoord(state.center[0], 'N', 'S')} / ${formatCoord(state.center[1], 'E', 'W')}`
      : null,
    layers,
    frame: state.frame,
    fade: state.fade,
  });

  posterEl.innerHTML = currentSvg;

  lastRenderMs = performance.now() - t0;
  updateReadout();
}

/** Coalesce rapid updates (dragging, slider) into one render per frame. */
function scheduleRender() {
  if (renderTimer) cancelAnimationFrame(renderTimer);
  renderTimer = requestAnimationFrame(() => {
    renderTimer = null;
    renderNow();
  });
}

function updateReadout() {
  const [lat, lon] = state.center;
  $('out-center').textContent = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  $('out-span').textContent = state.span.toFixed(4);

  const parts = [
    'node src/cli.js',
    `-c "${state.record.place}"`,
    `--center ${lat.toFixed(4)},${lon.toFixed(4)}`,
    `--span ${state.span.toFixed(4)}`,
    `--style ${state.style}`,
    `-s ${state.size}`,
  ];
  if (state.layers.building) parts.push('--buildings');
  if (state.layers.path) parts.push('--paths');
  if (!state.frame) parts.push('--no-frame');
  if (!state.coords) parts.push('--no-coords');
  if (state.fade === 0) parts.push('--no-fade');
  else if (Math.abs(state.fade - 0.18) > 0.001) parts.push(`--fade ${state.fade}`);
  parts.push('--dpi ' + $('dpi').value, '--pdf');

  $('out-cli').textContent = parts.join(' \\\n  ');

  const n = cachedGroups
    ? [...cachedGroups.values()].reduce((a, b) => a + b.length, 0)
    : 0;
  statusEl.textContent =
    `${n.toLocaleString()} features · ${lastRenderMs.toFixed(0)} ms · ` +
    `span ${state.span.toFixed(4)}°`;
}

// ---------------------------------------------------------------- interaction

/**
 * Whether a pointer event falls on the map area. Compares coordinates rather
 * than the event's target: blank ground between streets has no SVG element of
 * its own, and it has to be draggable too.
 */
function isOverMap(e) {
  const rect = posterEl.querySelector('svg')?.getBoundingClientRect();
  if (!rect) return false;
  const { mapW, mapH, W, m } = mapAspectFor(state.size);
  const pxPerUnit = rect.width / W;
  const x = (e.clientX - rect.left) / pxPerUnit - m;
  const y = (e.clientY - rect.top) / pxPerUnit - m;
  return x >= 0 && x <= mapW && y >= 0 && y <= mapH;
}

/**
 * Drag to pan.
 *
 * We convert pixel movement into degrees using the ratio between the map
 * viewport's on-screen size and its geographic span. Because the projection is
 * Mercator, longitude needs the cos(latitude) correction — without it, dragging
 * sideways moves the map at the wrong rate and the framing drifts.
 */
function installDrag() {
  let dragging = false;
  let startX = 0, startY = 0, startCenter = null;

  const onDown = (e) => {
    if (dragging || !isOverMap(e)) return;   // only the map drags, not the type
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    startCenter = [...state.center];
    posterEl.classList.add('dragging');
    posterEl.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };

  const onMove = (e) => {
    if (!dragging) return;

    const svg = posterEl.querySelector('svg');
    if (!svg) return;

    const rect = svg.getBoundingClientRect();
    const { mapW, mapH, W, H } = mapAspectFor(state.size);

    // On-screen pixels per SVG user unit (the SVG is uniformly scaled).
    const pxPerUnit = rect.height / H;
    const mapPxW = mapW * pxPerUnit;
    const mapPxH = mapH * pxPerUnit;

    const dxPx = e.clientX - startX;
    const dyPx = e.clientY - startY;

    const { aspect } = mapAspectFor(state.size);
    const cosLat = Math.cos((startCenter[0] * Math.PI) / 180);
    const lonSpan = (state.span * aspect) / cosLat;

    // Dragging right moves the viewport left (content follows the cursor).
    const dLat = (dyPx / mapPxH) * state.span;
    const dLon = -(dxPx / mapPxW) * lonSpan;

    state.center = [startCenter[0] + dLat, startCenter[1] + dLon];
    scheduleRender();
  };

  const onUp = (e) => {
    if (!dragging) return;
    dragging = false;
    posterEl.classList.remove('dragging');
    posterEl.releasePointerCapture?.(e.pointerId);
  };

  posterEl.addEventListener('pointerdown', onDown);
  posterEl.addEventListener('pointermove', (e) => {
    posterEl.classList.toggle('over-map', isOverMap(e));
  });
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

/** Zoom by a multiplicative step. clampView() keeps it within the data. */
function zoomBy(factor) {
  state.span *= factor;
  scheduleRender();
}

// ---------------------------------------------------------------- export

async function download(format) {
  if (!state.record) return;        // still loading the first city
  const buttons = ['dl-pdf', 'dl-png', 'dl-svg'].map($);
  buttons.forEach((b) => (b.disabled = true));
  const label = { pdf: 'dl-pdf', png: 'dl-png', svg: 'dl-svg' }[format];
  const original = $(label).textContent;
  $(label).textContent = 'Rendering…';
  const filename = `${state.city}-${state.style}-${state.size}.${format}`;

  try {
    renderNow();                    // pick up any change still waiting a frame
    const blob = format === 'svg'
      ? new Blob([currentSvg], { type: 'image/svg+xml' })
      : await exportRaster({
          svg: currentSvg,
          size: getPaperSize(state.size),
          dpi: Number($('dpi').value),
          format,
          background: getStyle(state.style).background,
          onProgress: (done) => {
            $(label).textContent = `Rendering… ${Math.round(done * 100)}%`;
          },
        });

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    // Safari reads the blob after click() returns, so do not revoke it yet.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    statusEl.textContent = `export failed: ${err.message}`;
  } finally {
    buttons.forEach((b) => (b.disabled = false));
    $(label).textContent = original;
  }
}

// ---------------------------------------------------------------- boot

let cities = [];

/**
 * City files are gzipped JSON, unpacked here so any static host can serve them
 * as plain files. Checking the magic bytes covers uncompressed .json downloads
 * and hosts that already decode .gz in transit.
 */
async function fetchRecord(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  const isGzip = head[0] === 0x1f && head[1] === 0x8b;
  return new Response(
    isGzip ? blob.stream().pipeThrough(new DecompressionStream('gzip')) : blob
  ).json();
}

let loadingSlug = null;

async function loadCity(slug) {
  loadingSlug = slug;
  statusEl.textContent = 'loading city…';
  let record;
  try {
    record = await fetchRecord(cities.find((c) => c.slug === slug).url);
  } catch (err) {
    if (loadingSlug === slug) statusEl.textContent = `could not load this city: ${err.message}`;
    return;
  }
  if (loadingSlug !== slug) return;   // another city was picked meanwhile

  state.record = record;
  state.city = slug;
  state.center = [...record.center];
  cachedKey = '';

  // Disable layer toggles the download does not contain, so the UI cannot
  // promise detail the data lacks.
  for (const [layer, id] of [['building', 'l-building'], ['path', 'l-path']]) {
    const el = $(id);
    const has = state.record.layers?.includes(layer);
    el.disabled = !has;
    el.parentElement.title = has ? '' : `not in this city's download`;
    el.parentElement.style.opacity = has ? '' : '0.45';
    if (!has) { el.checked = false; state.layers[layer] = false; }
  }

  renderNow();
}

/** Opened first when present: the city the poster style was designed around. */
const DEFAULT_CITY = 'innsbruck-austria';

async function init() {
  const res = await fetch('/data/cities.json');
  if (!res.ok) throw new Error('could not load the list of cities');
  cities = await res.json();

  if (!cities.length) {
    statusEl.textContent =
      'No cities downloaded. Run:  node src/cli.js fetch "Innsbruck, Austria"';
    return;
  }

  const citySel = $('city');
  for (const c of cities) {
    const opt = document.createElement('option');
    opt.value = c.slug;
    opt.textContent = c.place;
    citySel.append(opt);
  }

  const styleSel = $('style');
  for (const [key, s] of Object.entries(STYLES)) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = `${key} — ${s.description.split('—')[0].trim()}`;
    styleSel.append(opt);
  }
  styleSel.value = state.style;

  const sizeSel = $('size');
  for (const key of Object.keys(PAPER_SIZES)) {
    const opt = document.createElement('option');
    const [w, h] = PAPER_SIZES[key];
    opt.value = key;
    opt.textContent = `${key}  (${w}×${h} mm)`;
    sizeSel.append(opt);
  }
  sizeSel.value = state.size;

  // --- wiring ---
  citySel.onchange = () => loadCity(citySel.value);
  styleSel.onchange = () => { state.style = styleSel.value; scheduleRender(); };
  sizeSel.onchange = () => { state.size = sizeSel.value; scheduleRender(); };

  for (const [layer, id] of Object.entries({
    building: 'l-building', path: 'l-path', green: 'l-green', rail: 'l-rail',
  })) {
    $(id).onchange = (e) => { state.layers[layer] = e.target.checked; scheduleRender(); };
  }

  $('o-frame').onchange = (e) => { state.frame = e.target.checked; scheduleRender(); };
  $('o-coords').onchange = (e) => { state.coords = e.target.checked; scheduleRender(); };
  $('o-fade').oninput = (e) => { state.fade = Number(e.target.value); scheduleRender(); };
  $('title').oninput = (e) => { state.title = e.target.value; scheduleRender(); };
  $('subtitle').oninput = (e) => { state.subtitle = e.target.value; scheduleRender(); };
  $('dpi').onchange = updateReadout;

  $('zoom-in').onclick = () => zoomBy(1 / 1.25);
  $('zoom-out').onclick = () => zoomBy(1.25);

  $('dl-pdf').onclick = () => download('pdf');
  $('dl-png').onclick = () => download('png');
  $('dl-svg').onclick = () => download('svg');

  $('copy-cli').onclick = async () => {
    await navigator.clipboard.writeText($('out-cli').textContent);
    $('copy-cli').textContent = 'Copied';
    setTimeout(() => ($('copy-cli').textContent = 'Copy'), 1200);
  };

  // Keyboard zoom, matching the on-screen buttons.
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) return;
    if (e.key === '+' || e.key === '=') zoomBy(1 / 1.25);
    if (e.key === '-' || e.key === '_') zoomBy(1.25);
  });

  installDrag();
  const initial = cities.find((c) => c.slug === DEFAULT_CITY) ?? cities[0];
  citySel.value = initial.slug;
  await loadCity(initial.slug);
}

init().catch((err) => {
  statusEl.textContent = `error: ${err.message}`;
  console.error(err);
});
