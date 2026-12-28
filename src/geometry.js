/**
 * Geometry: OSM elements -> GeoJSON -> projected SVG path data.
 */

import { geoMercator, geoPath } from 'd3-geo';
import { AREA_LAYERS } from './styles.js';
import { seaRings } from './coastline.js';

/**
 * Decide which layer an OSM element belongs to, by re-testing its tags against
 * the same rules we queried with. We need this because Overpass returns one
 * flat list of elements with no indication of which sub-query matched.
 *
 * Order matters: an element tagged both `highway=service` and `railway=tram`
 * should land in whichever bucket we check first. We check most-specific first.
 */
const CLASSIFIERS = [
  ['motorway',  (t) => /^(motorway|motorway_link|trunk|trunk_link)$/.test(t.highway ?? '')],
  ['primary',   (t) => /^(primary|primary_link)$/.test(t.highway ?? '')],
  ['secondary', (t) => /^(secondary|secondary_link|tertiary|tertiary_link)$/.test(t.highway ?? '')],
  ['minor',     (t) => /^(residential|unclassified|living_street|pedestrian|service)$/.test(t.highway ?? '')],
  ['path',      (t) => /^(footway|path|track|cycleway|steps)$/.test(t.highway ?? '')],
  ['rail',      (t) => /^(rail|light_rail|subway|tram|narrow_gauge)$/.test(t.railway ?? '')],
  ['water',     (t) => t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir'],
  ['waterway',  (t) => /^(river|stream|canal)$/.test(t.waterway ?? '')],
  ['green',     (t) =>
      /^(park|garden|pitch|golf_course)$/.test(t.leisure ?? '') ||
      /^(forest|grass|meadow|cemetery|recreation_ground)$/.test(t.landuse ?? '') ||
      /^(wood|scrub|grassland)$/.test(t.natural ?? '')],
  ['building',  (t) => Boolean(t.building)],
  ['contour',   (t) => Boolean(t.contour)],   // from contours.js, not OSM
];

function classify(tags = {}) {
  for (const [layer, test] of CLASSIFIERS) {
    if (test(tags)) return layer;
  }
  return null;
}

/** A closed way is one whose first and last coordinate coincide. */
function isClosed(coords) {
  if (coords.length < 4) return false;
  const [ax, ay] = coords[0];
  const [bx, by] = coords[coords.length - 1];
  return ax === bx && ay === by;
}

/**
 * Signed area of a ring via the shoelace formula. The SIGN encodes winding
 * direction: negative here means clockwise in (lon, lat).
 */
function signedArea(ring) {
  let sum = 0;
  for (let i = 0, n = ring.length - 1; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

/**
 * Force a ring to clockwise winding in (lon, lat).
 *
 * This is essential and non-obvious. d3-geo interprets GeoJSON polygons as
 * SPHERICAL, so a ring's winding decides which side of it is the interior.
 * OSM makes no winding guarantee, so a good fraction of closed ways arrive
 * wound the other way — and d3 then reads them as "the whole globe except this
 * pond", projecting to coordinates in the millions and flooding the poster.
 *
 * The GeoJSON spec's right-hand rule says outer rings should be
 * counter-clockwise, but d3-geo predates that and expects the opposite. We
 * normalise to what d3 actually wants.
 */
function toClockwise(ring) {
  return signedArea(ring) > 0 ? [...ring].reverse() : ring;
}

/** Smallest [south, west, north, east] around a list of coordinates. */
function boundsOf(coords) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of coords) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minY, minX, maxY, maxX];
}

/**
 * Whether `ring` lies inside `outer`. An island can touch the shore, so this
 * lets a few of its points vote instead of trusting a single one.
 */
function isInside(ring, outer) {
  const step = Math.max(1, Math.floor(ring.length / 7));
  let votes = 0, asked = 0;
  for (let p = 0; p < ring.length; p += step) {
    const [x, y] = ring[p];
    let inside = false;
    for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
      const [xi, yi] = outer[i];
      const [xj, yj] = outer[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    asked++;
    if (inside) votes++;
  }
  return votes * 2 > asked;
}

/**
 * Stitch multipolygon relation members into closed rings.
 *
 * An OSM multipolygon's outer boundary is frequently split across many member
 * ways that are individually open — way A ends where way B begins, and only
 * the full chain closes. Treating each member as its own shape produces either
 * dropped areas or, worse, spurious giant polygons.
 *
 * We walk the members greedily: take an unused fragment, then repeatedly append
 * whichever remaining fragment starts (or, reversed, ends) at the current tail,
 * until we return to the start or run out of matches.
 */
function assembleRings(members) {
  const fragments = [];
  for (const m of members) {
    if (!m.geometry) continue;
    const coords = normalizeCoords(m.geometry);
    if (coords.length >= 2) fragments.push(coords);
  }

  const key = ([x, y]) => `${x.toFixed(7)},${y.toFixed(7)}`;
  const used = new Array(fragments.length).fill(false);
  const rings = [];

  for (let i = 0; i < fragments.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let ring = [...fragments[i]];

    // Keep extending the tail until nothing else connects.
    let extended = true;
    while (extended && !isClosed(ring)) {
      extended = false;
      const tail = key(ring[ring.length - 1]);

      for (let j = 0; j < fragments.length; j++) {
        if (used[j]) continue;
        const frag = fragments[j];

        if (key(frag[0]) === tail) {
          ring = ring.concat(frag.slice(1));
          used[j] = true;
          extended = true;
          break;
        }
        if (key(frag[frag.length - 1]) === tail) {
          ring = ring.concat([...frag].reverse().slice(1));
          used[j] = true;
          extended = true;
          break;
        }
      }
    }

    rings.push(ring);
  }

  return rings;
}

/**
 * Normalise an Overpass geometry array to `[lon, lat]` pairs.
 *
 * Two shapes reach here:
 *   - `{lat, lon}` objects, straight from a live Overpass response
 *   - `[lon, lat]` arrays, from a compacted data/ file (see compact.js)
 *
 * Nulls appear when a way extends past the query bbox; they must be dropped or
 * the projection yields NaN, which makes renderers discard the entire path.
 */
function normalizeCoords(geom) {
  const out = [];
  for (const p of geom) {
    if (!p) continue;
    if (Array.isArray(p)) {
      if (Number.isFinite(p[0]) && Number.isFinite(p[1])) out.push(p);
    } else if (Number.isFinite(p.lon) && Number.isFinite(p.lat)) {
      out.push([p.lon, p.lat]);
    }
  }
  return out;
}

/**
 * Convert raw Overpass elements into GeoJSON features grouped by layer.
 *
 * Overpass `out geom` gives ways a `geometry` array of {lat, lon}, and gives
 * relations a `members` array where each member carries its own geometry. A
 * multipolygon becomes one polygon per outer ring, with its holes cut out.
 *
 * The result does not depend on the crop, so the picker groups a city once.
 * Each feature carries its `bounds`; render.js uses them to skip what a crop
 * does not show.
 *
 * `bbox` is the area `elements` was downloaded for. It is needed to fill the
 * sea, which has no polygon of its own; see coastline.js.
 */
export function toFeatureGroups(elements, { bbox = null } = {}) {
  const groups = new Map();
  const coastline = [];

  const push = (layer, type, coordinates, properties = {}) => {
    if (!groups.has(layer)) groups.set(layer, []);
    groups.get(layer).push({
      type: 'Feature',
      geometry: { type, coordinates },
      bounds: boundsOf(type === 'Polygon' ? coordinates.flat() : coordinates),
      properties,
    });
  };

  for (const el of elements) {
    if (el.tags?.natural === 'coastline' && el.type === 'way' && el.geometry) {
      const coords = normalizeCoords(el.geometry);
      if (coords.length > 1) coastline.push(coords);
    }

    const layer = classify(el.tags);
    if (!layer) continue;
    const isArea = AREA_LAYERS.has(layer);

    if (el.type === 'way' && el.geometry) {
      const coords = normalizeCoords(el.geometry);

      if (coords.length < 2) continue;

      if (isArea && isClosed(coords)) {
        push(layer, 'Polygon', [toClockwise(coords)]);
      } else if (!isArea) {
        push(layer, 'LineString', coords, el.tags.contour === 'minor' ? { minorContour: true } : {});
      }
    } else if (el.type === 'relation' && el.members) {
      if (isArea) {
        const ringsOf = (test) => assembleRings(el.members.filter(test)).filter(isClosed);
        const outers = ringsOf((m) => m.role !== 'inner').map((ring) => [toClockwise(ring)]);

        // Winding cuts the holes: a counter-clockwise ring subtracts from the
        // fill, also after render.js merges a layer into a single path.
        for (const hole of ringsOf((m) => m.role === 'inner')) {
          const owner = outers.length === 1 ? outers[0] : outers.find(([o]) => isInside(hole, o));
          owner?.push([...toClockwise(hole)].reverse());
        }
        for (const rings of outers) push(layer, 'Polygon', rings);
      } else {
        for (const member of el.members) {
          if (!member.geometry) continue;
          const coords = normalizeCoords(member.geometry);
          if (coords.length < 2) continue;
          push(layer, 'LineString', coords);
        }
      }
    }
  }

  const sea = bbox ? seaRings(coastline, bbox) : [];
  if (sea.length) push('water', 'Polygon', sea);

  return groups;
}

/**
 * Build a Mercator projection fitted to a bbox, rendering into a canvas of
 * `width` x `height` user units.
 *
 * The subtlety: we do NOT use `fitExtent` on the data's own extent, because
 * that would let the framing drift depending on how far stray ways poke out of
 * the bbox. Instead we fit the *requested* bbox exactly, then clip. That makes
 * framing deterministic and reproducible.
 *
 * bbox is [south, west, north, east].
 */
export function buildProjection(bbox, width, height) {
  const [s, w, n, e] = bbox;

  // WINDING ORDER IS CRITICAL. d3-geo treats GeoJSON polygons as spherical, so
  // a ring's winding decides which side is "inside". Wound the wrong way, this
  // box means "the entire globe except this box" — fitExtent then fits the
  // whole Earth to the canvas and the city collapses to a single pixel.
  // Clockwise in (lon, lat) gives the small-interior reading we want.
  const bboxPolygon = {
    type: 'Polygon',
    coordinates: [[[w, s], [w, n], [e, n], [e, s], [w, s]]],
  };

  // precision(0) disables adaptive resampling of straight segments. That is
  // meant for great-circle arcs across continents; at city scale it only
  // multiplies point counts. Set it before fitExtent so the fit accounts for it.
  const projection = geoMercator().precision(0);

  // fitExtent scales+translates so the given GeoJSON fills the box. Passing the
  // bbox polygon means the map edges land exactly on the canvas edges.
  projection.fitExtent([[0, 0], [width, height]], bboxPolygon);

  return projection;
}

/** Turn a projection into an SVG path generator. */
export function buildPathGenerator(projection) {
  return geoPath(projection);
}

/**
 * Round path coordinates to a fixed number of decimals.
 *
 * SVG path data from d3 carries full float precision (e.g. "1234.5678901234").
 * At poster scale, anything past 1 decimal place is far below a printer dot.
 * Truncating typically cuts file size by 40-50% with zero visible difference.
 */
export function roundPath(d, decimals = 1) {
  return d.replace(/-?\d+\.\d+/g, (m) => {
    const n = Number(m);
    return String(Number(n.toFixed(decimals)));
  });
}

/**
 * Every layer we can draw, in no particular order.
 *
 * Declared here rather than derived from overpass.js so this module stays free
 * of Node/network dependencies — the browser picker imports it directly.
 */
export const ALL_LAYERS = [
  'motorway', 'primary', 'secondary', 'minor', 'path',
  'rail', 'water', 'waterway', 'green', 'building', 'contour',
];
