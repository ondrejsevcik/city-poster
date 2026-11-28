/**
 * Compact downloaded city data.
 *
 * Overpass returns everything it knows: full 7-decimal coordinates (~1 cm
 * precision) and every tag on every element, including tens of thousands of
 * address tags that rendering never reads. Since we commit `data/` to keep the
 * project usable when Overpass is down, it is worth shrinking it first.
 *
 * Two lossless-for-our-purposes reductions:
 *
 *   1. Round coordinates to 6 decimals (~11 cm at this latitude). A 50x70 cm
 *      poster at 300 DPI resolves ~2 m per pixel at city scale, so this is
 *      four orders of magnitude below anything visible.
 *   2. Keep only the tags the classifier actually reads.
 *
 * Everything the renderer needs survives; the files get much smaller.
 */

/** Tags read by the layer classifier in geometry.js. Anything else is dropped. */
const KEEP_TAGS = new Set([
  'highway',
  'railway',
  'natural',
  'waterway',
  'landuse',
  'leisure',
  'building',
]);

const COORD_DECIMALS = 6;

function roundCoord(v) {
  return Number(v.toFixed(COORD_DECIMALS));
}

/**
 * Store coordinates as [lon, lat] pairs rather than {lat, lon} objects.
 *
 * This is the single biggest size lever. Overpass's object form costs about
 * 42 bytes per point once serialised; the array form is roughly 22 — and a
 * dense capital carries well over a million points. The order matches GeoJSON's
 * own [lon, lat] convention, so geometry.js consumes it directly.
 */
function compactGeometry(geom) {
  if (!Array.isArray(geom)) return geom;
  return geom.map((p) =>
    p ? [roundCoord(p.lon), roundCoord(p.lat)] : null
  );
}

function compactTags(tags) {
  if (!tags) return undefined;
  const out = {};
  let any = false;
  for (const [k, v] of Object.entries(tags)) {
    if (KEEP_TAGS.has(k)) {
      out[k] = v;
      any = true;
    }
  }
  return any ? out : undefined;
}

/**
 * Compact a single Overpass element, returning null if it carries nothing we
 * can draw (no recognised tags means the classifier would skip it anyway).
 */
function compactElement(el) {
  const tags = compactTags(el.tags);
  if (!tags) return null;

  // `id` is never read after classification, so it is dropped too.
  const out = { type: el.type, tags };

  if (el.geometry) {
    out.geometry = compactGeometry(el.geometry);
  }

  if (el.members) {
    // Only members carrying geometry matter; role decides outer vs inner ring.
    const members = el.members
      .filter((m) => m.geometry)
      .map((m) => ({ role: m.role, geometry: compactGeometry(m.geometry) }));
    if (members.length) out.members = members;
  }

  // Drop anything with no usable geometry at all.
  if (!out.geometry && !out.members) return null;

  return out;
}

/** Compact a whole city record in place, returning stats. */
export function compactCity(record) {
  const before = record.elements.length;

  const elements = [];
  for (const el of record.elements) {
    const c = compactElement(el);
    if (c) elements.push(c);
  }

  record.elements = elements;
  record.compacted = true;

  return { before, after: elements.length };
}
