/**
 * Overpass API client.
 *
 * Overpass is a read-only query service over the OpenStreetMap database. We ask
 * it for every way/relation of interest inside a bounding box, and it returns
 * raw nodes + ways which we stitch into coordinate rings ourselves.
 *
 * We use `out geom;` rather than `out body;` so that Overpass inlines the
 * lat/lon of every node directly onto each way. That costs more bandwidth but
 * saves us from having to resolve node references by hand.
 */

/**
 * Public Overpass instances, tried in order.
 *
 * These are volunteer-run and fail often — 429 under load, 502/504 when a
 * backend is down, and occasionally all at once. Rotating widely turns most
 * outages into a slow success rather than a hard failure, which is also why
 * `fetch` exists: download a city once and stop depending on any of them.
 */
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.osm.jp/api/interpreter',
  'https://overpass.osm.ch/api/interpreter',
];

/**
 * Tag selectors per layer. Order here is irrelevant; draw order is decided by
 * the style module. Each entry is a list of Overpass filter expressions that
 * get unioned together.
 */
export const LAYER_QUERIES = {
  // Roads, split into tiers so the style can assign different stroke widths.
  motorway: ['way["highway"~"^(motorway|motorway_link|trunk|trunk_link)$"]'],
  primary: ['way["highway"~"^(primary|primary_link)$"]'],
  secondary: ['way["highway"~"^(secondary|secondary_link|tertiary|tertiary_link)$"]'],
  minor: ['way["highway"~"^(residential|unclassified|living_street|pedestrian|service)$"]'],
  path: ['way["highway"~"^(footway|path|track|cycleway|steps)$"]'],

  // Rail gets its own tier — in the reference poster the rail corridor reads as
  // a distinct dark line through the valley floor.
  rail: ['way["railway"~"^(rail|light_rail|subway|tram|narrow_gauge)$"]'],

  // Water. Rivers are linear ways; lakes/riverbanks are closed areas, so we
  // pull both and let the renderer decide fill vs stroke by geometry.
  water: [
    'way["natural"="water"]',
    'relation["natural"="water"]',
    'way["waterway"="riverbank"]',
    'relation["waterway"="riverbank"]',
    'way["landuse"="reservoir"]',
    'way["natural"="coastline"]',   // the sea; filled by coastline.js
  ],
  waterway: ['way["waterway"~"^(river|stream|canal)$"]'],

  // Green space — parks, forest, cemeteries. Subtle in the reference but it
  // gives the composition tonal variation.
  green: [
    'way["leisure"~"^(park|garden|pitch|golf_course)$"]',
    'relation["leisure"~"^(park|garden|golf_course)$"]',
    'way["landuse"~"^(forest|grass|meadow|cemetery|recreation_ground)$"]',
    'relation["landuse"~"^(forest|grass|meadow)$"]',
    'way["natural"~"^(wood|scrub|grassland)$"]',
    'relation["natural"~"^(wood|scrub)$"]',
  ],

  // Building footprints. These are what create the fine-grained "texture" of
  // the urban core. They are also by far the largest layer — a mid-size city
  // can be 100k+ polygons — so they are opt-in via --buildings.
  building: ['way["building"]', 'relation["building"]'],
};

// geometry.js declares ALL_LAYERS independently so it stays importable in the
// browser. Fail loudly here if the two ever drift, rather than silently
// dropping a layer from queries or from CLI validation.
import { ALL_LAYERS } from './geometry.js';
{
  const queried = Object.keys(LAYER_QUERIES).sort().join(',');
  // Contours come from elevation data; see contours.js.
  const declared = ALL_LAYERS.filter((l) => l !== 'contour').sort().join(',');
  if (queried !== declared) {
    throw new Error(
      `Layer lists out of sync.\n  overpass.js: ${queried}\n  geometry.js: ${declared}`
    );
  }
}

/**
 * Build an Overpass QL query string for the requested layers within a bbox.
 * bbox is [south, west, north, east] — Overpass's own coordinate order.
 */
export function buildQuery(layers, bbox, timeout = 180) {
  const bboxStr = bbox.join(',');
  const parts = [];

  for (const layer of layers) {
    const selectors = LAYER_QUERIES[layer];
    if (!selectors) throw new Error(`Unknown layer: ${layer}`);
    for (const sel of selectors) {
      parts.push(`  ${sel}(${bboxStr});`);
    }
  }

  return [
    `[out:json][timeout:${timeout}];`,
    '(',
    ...parts,
    ');',
    'out geom;',
  ].join('\n');
}

/**
 * POST a query to Overpass, falling back across mirrors. Overpass instances
 * rate-limit aggressively and return 429/504 under load, so we retry with
 * backoff before moving to the next mirror.
 */
export async function runQuery(query, { onProgress = () => {}, expectNonEmpty = true } = {}) {
  let lastError;

  for (const endpoint of ENDPOINTS) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        onProgress(`querying ${new URL(endpoint).host} (attempt ${attempt + 1})`);

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            // Overpass asks that clients identify themselves.
            'User-Agent': 'city-poster/1.0 (+https://github.com/ondrejsevcik/city-poster)',
          },
          body: new URLSearchParams({ data: query }),
        });

        if (res.status === 429 || res.status === 504) {
          const wait = 2000 * (attempt + 1);
          lastError = new Error(`HTTP ${res.status} (server busy)`);
          onProgress(`rate-limited (${res.status}), waiting ${wait / 1000}s`);
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        }

        const json = await res.json();
        const count = json.elements?.length ?? 0;

        // When a query runs out of time or memory, Overpass still answers 200
        // with whatever it had found so far. Only this remark gives it away.
        if (/runtime error/i.test(json.remark ?? '')) {
          throw new Error(`incomplete result: ${json.remark}`);
        }

        // A mirror can be broken in a way that HTTP status does not reveal:
        // serving an empty or uninitialised database, it returns 200 with a
        // well-formed but empty element list. Trusting that writes a blank
        // poster (or worse, poisons the local cache) with no visible error.
        // Any city-scale query returning nothing is treated as mirror failure.
        if (expectNonEmpty && count === 0) {
          throw new Error('mirror returned 0 elements — likely stale or empty database');
        }

        onProgress(`received ${count} elements`);
        return json;
      } catch (err) {
        lastError = err;
        onProgress(`error: ${err.message}`);
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }

  throw new Error(`All Overpass endpoints failed. Last error: ${lastError?.message}`);
}

/**
 * Geocode a place name to a bounding box using Nominatim.
 * Returns { name, displayName, lat, lon, bbox: [s, w, n, e] }.
 */
export async function geocode(place) {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', place);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '1');

  const res = await fetch(url, {
    headers: { 'User-Agent': 'city-poster/1.0 (+https://github.com/ondrejsevcik/city-poster)' },
  });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);

  const results = await res.json();
  if (!results.length) throw new Error(`No geocoding result for "${place}"`);

  const r = results[0];
  // Nominatim returns boundingbox as [south, north, west, east] strings.
  const [s, n, w, e] = r.boundingbox.map(Number);

  return {
    displayName: r.display_name,
    lat: Number(r.lat),
    lon: Number(r.lon),
    bbox: [s, w, n, e],
  };
}
