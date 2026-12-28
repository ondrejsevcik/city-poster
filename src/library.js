/**
 * Local city data library.
 *
 * Downloading a generous bbox once per city and re-cropping locally is a much
 * better fit for poster work than querying per render:
 *
 *   - Reframing (pan/zoom) becomes instant and free, so an interactive
 *     picker is viable at all.
 *   - Overpass is volunteer infrastructure that regularly returns 500/502/429.
 *     One download turns a flaky dependency into a one-time cost.
 *   - Everything works offline afterwards.
 *
 * We store the raw Overpass elements rather than pre-projected geometry so the
 * same file serves any style, size, crop, or layer selection later.
 */

import { writeFile, readFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

import { geocode, buildQuery, runQuery, LAYER_QUERIES } from './overpass.js';

export const DATA_DIR = 'data';

/**
 * City files are written gzipped (`<slug>.json.gz`). JSON compresses about
 * 5:1, which keeps even a dense capital well under GitHub's per-file limits.
 * Plain `<slug>.json` is still read, so older downloads keep working.
 */
const EXTENSIONS = ['.json.gz', '.json'];

/** Path of a city's local data file, or null if it has none. */
export function cityPath(slugOrName) {
  const slug = citySlug(slugOrName);
  for (const ext of EXTENSIONS) {
    const p = join(DATA_DIR, slug + ext);
    if (existsSync(p)) return p;
  }
  return null;
}

async function readRecord(path) {
  const buf = await readFile(path);
  const text = path.endsWith('.gz') ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  return JSON.parse(text);
}

/** Every layer we know how to draw — a city download grabs the lot. */
const ALL = Object.keys(LAYER_QUERIES);

export function citySlug(name) {
  const slug = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')   // strip accents so "Zürich" -> "zurich"
    .normalize('NFC')
    // Keep letters of every script, or "Москва" and "東京" share an empty slug.
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  if (!slug) throw new Error(`"${name}" has no letters or digits to name a file with`);
  return slug;
}

/**
 * Expand a bbox around its centre by a factor, with the cos(latitude)
 * correction on longitude.
 *
 * We deliberately download MORE than the default framing needs. Poster crops
 * are usually tighter than a city's administrative bounds, but users pan
 * around, and re-downloading because someone nudged the view 2km north defeats
 * the whole point.
 */
export function expandBbox(bbox, factor) {
  const [s, w, n, e] = bbox;
  const cLat = (s + n) / 2;
  const cLon = (w + e) / 2;
  const latSpan = (n - s) * factor;
  const lonSpan = (e - w) * factor;
  return [
    cLat - latSpan / 2,
    cLon - lonSpan / 2,
    cLat + latSpan / 2,
    cLon + lonSpan / 2,
  ];
}

/**
 * Download a city's OSM data to data/<slug>.json.gz.
 *
 * `padding` multiplies the geocoded bbox. Note this is applied to whichever
 * bbox we start from — for cities whose administrative area is enormous
 * (mountain municipalities, merged metros) the caller may want to pass an
 * explicit centre and span instead.
 */
export async function fetchCity(place, {
  padding = 1.4,
  center = null,
  span = null,
  buildings = true,
  contours = false,
  onProgress = () => {},
} = {}) {
  if (center && !span) throw new Error('--center needs --span, the height of the area in degrees');
  citySlug(place);   // reject an unusable name before the long download

  onProgress(`geocoding "${place}"`);
  const geo = await geocode(place);
  onProgress(geo.displayName);

  let bbox;
  if (span) {
    // Explicit framing: a square-ish window of `span` degrees latitude around
    // the given (or geocoded) point, longitude widened by 1/cos(lat) so it covers the same
    // ground distance east-west as north-south.
    const [lat, lon] = center ?? [geo.lat, geo.lon];
    const cosLat = Math.cos((lat * Math.PI) / 180);
    bbox = [
      lat - span / 2,
      lon - span / 2 / cosLat,
      lat + span / 2,
      lon + span / 2 / cosLat,
    ];
  } else {
    bbox = expandBbox(geo.bbox, padding);
  }

  const layers = buildings ? ALL : ALL.filter((l) => l !== 'building');
  onProgress(
    `bbox S${bbox[0].toFixed(4)} W${bbox[1].toFixed(4)} ` +
    `N${bbox[2].toFixed(4)} E${bbox[3].toFixed(4)}`
  );
  onProgress(`fetching ${layers.length} layers${buildings ? ' (incl. buildings — slow)' : ''}`);

  const query = buildQuery(layers, bbox, 600);
  const osm = await runQuery(query, { onProgress });

  // Belt and braces: never persist an empty download. A blank data file would
  // silently shadow the live path on every later render, so failing loudly here
  // is much better than writing it.
  if (!osm.elements?.length) {
    throw new Error(
      'Overpass returned no elements — refusing to save an empty city file. ' +
      'Try again shortly, or widen --span.'
    );
  }

  // Strip tags and coordinate precision we never render. Halves file size
  // before gzip — see AGENTS.md.
  const { compactCity } = await import('./compact.js');

  const record = {
    version: 1,
    place,
    displayName: geo.displayName,
    // The geocoded centre is often the administrative centroid, which for
    // mountain cities sits away from the urban core. Stored for reference; the
    // picker lets the user choose the real framing.
    center: [geo.lat, geo.lon],
    bbox,
    layers,
    fetchedAt: new Date().toISOString(),
    elements: osm.elements ?? [],
  };

  const stats = compactCity(record);
  onProgress(`compacted ${stats.before} -> ${stats.after} renderable elements`);

  if (contours) await attachContours(record, onProgress);
  await saveRecord(record, onProgress);
  return record;
}

/** Replace a record's contour lines with freshly computed ones. */
async function attachContours(record, onProgress) {
  const { contourElements } = await import('./contours.js');
  const lines = await contourElements(record.bbox, { onProgress });
  onProgress(`${lines.length} contour lines`);
  record.elements = record.elements.filter((el) => !el.tags?.contour).concat(lines);
  record.layers = [...record.layers.filter((l) => l !== 'contour'), 'contour'];
}

/** Add terrain contours to a city that is already downloaded. */
export async function addContours(slugOrName, { onProgress = () => {} } = {}) {
  const record = await loadCity(slugOrName);
  await attachContours(record, onProgress);
  await saveRecord(record, onProgress);
}

async function saveRecord(record, onProgress) {
  await mkdir(DATA_DIR, { recursive: true });
  const path = join(DATA_DIR, `${citySlug(record.place)}.json.gz`);
  const gz = gzipSync(JSON.stringify(record), { level: 9 });
  await writeFile(path, gz);

  // A plain .json from an older download would otherwise sit next to the new
  // file; cityPath() prefers .json.gz, so it is harmless, just stale.
  const mb = (gz.length / 1024 / 1024).toFixed(1);
  onProgress(`saved ${path} (${record.elements.length} elements, ${mb} MB gzipped)`);
}

/** Load a previously downloaded city. */
export async function loadCity(slugOrName) {
  const path = cityPath(slugOrName);
  if (!path) {
    const have = await listCities();
    throw new Error(
      `No local data for "${slugOrName}". ` +
      (have.length
        ? `Available: ${have.map((c) => c.slug).join(', ')}. `
        : '') +
      `Download it with:  node src/cli.js fetch "${slugOrName}"`
    );
  }
  return readRecord(path);
}

/** List downloaded cities with lightweight metadata. */
export async function listCities() {
  if (!existsSync(DATA_DIR)) return [];
  const slugs = new Set();
  for (const f of await readdir(DATA_DIR)) {
    const ext = EXTENSIONS.find((e) => f.endsWith(e));
    if (ext) slugs.add(f.slice(0, -ext.length));
  }

  const out = [];
  for (const slug of [...slugs].sort()) {
    try {
      const rec = await readRecord(cityPath(slug));
      out.push({
        slug,
        place: rec.place,
        displayName: rec.displayName,
        center: rec.center,
        bbox: rec.bbox,
        elements: rec.elements?.length ?? 0,
        fetchedAt: rec.fetchedAt,
      });
    } catch {
      // Skip unreadable/partial files rather than failing the whole listing.
    }
  }
  return out;
}

/**
 * What the picker needs to offer each city: its name and where to load it.
 * The dev server and the static build both serve this as /data/cities.json.
 */
export async function cityIndex() {
  return (await listCities()).map(({ slug, place }) => ({
    slug,
    place,
    url: `/${cityPath(slug)}`,
  }));
}
