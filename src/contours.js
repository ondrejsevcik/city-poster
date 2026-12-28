/**
 * Terrain contour lines from the Copernicus elevation model (GLO-30).
 *
 * OSM has no elevation. This reads the 1°x1° height tiles covering a city from
 * the public AWS mirror and turns them into lines that are stored in the city
 * file like any other layer. Used by the CLI only, once per city.
 */

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { blur2 } from 'd3-array';
import { contours } from 'd3-contour';

const HOST = 'https://copernicus-dem-30m.s3.amazonaws.com';
const CACHE_DIR = '.cache';

/** Grid cells per degree: one arc-second, the tiles' own resolution. */
const RES = 3600;
/** Extra cells around the bbox, so the blur and line ends fall outside it. */
const PAD = 12;

function tileName(lat, lon) {
  const ns = `${lat < 0 ? 'S' : 'N'}${String(Math.abs(lat)).padStart(2, '0')}`;
  const ew = `${lon < 0 ? 'W' : 'E'}${String(Math.abs(lon)).padStart(3, '0')}`;
  return `Copernicus_DSM_COG_10_${ns}_00_${ew}_00_DEM`;
}

/** Local path of a tile, downloading it (~40 MB) if needed. Null for open sea. */
async function getTile(lat, lon, onProgress) {
  const name = tileName(lat, lon);
  const path = join(CACHE_DIR, `${name}.tif`);
  if (existsSync(path)) return path;

  onProgress(`downloading elevation tile ${name}`);
  const res = await fetch(`${HOST}/${name}/${name}.tif`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Elevation tile ${name}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(path, bytes);
  return path;
}

/** Heights on a regular grid. Row 0 is the northernmost. */
async function readHeights({ west, north, width, height }, onProgress) {
  const sharp = (await import('sharp')).default;
  const values = new Float64Array(width * height);
  const south = north - (height - 1) / RES;
  const east = west + (width - 1) / RES;

  for (let lat = Math.floor(south); lat <= Math.floor(north); lat++) {
    for (let lon = Math.floor(west); lon <= Math.floor(east); lon++) {
      const path = await getTile(lat, lon, onProgress);
      if (!path) continue;   // sea level

      const open = () => sharp(path, { limitInputPixels: false });
      const tile = await open().metadata();
      // Tiles get narrower towards the poles, so columns are scaled.
      const col = (x) => Math.round((west + x / RES - lon) * tile.width);
      const row = (y) => Math.round((lat + 1 - (north - y / RES)) * tile.height);

      const cols = [], rows = [];
      for (let x = 0; x < width; x++) if (col(x) >= 0 && col(x) < tile.width) cols.push(x);
      for (let y = 0; y < height; y++) if (row(y) >= 0 && row(y) < tile.height) rows.push(y);
      if (!cols.length || !rows.length) continue;

      const left = col(cols[0]);
      const top = row(rows[0]);
      const { data, info } = await open()
        .extract({
          left,
          top,
          width: col(cols.at(-1)) - left + 1,
          height: row(rows.at(-1)) - top + 1,
        })
        .raw({ depth: 'float' })
        .toBuffer({ resolveWithObject: true });
      const heights = new Float32Array(data.buffer, data.byteOffset, data.length / 4);

      for (const y of rows) {
        for (const x of cols) {
          values[y * width + x] =
            heights[((row(y) - top) * info.width + col(x) - left) * info.channels];
        }
      }
    }
  }
  return values;
}

/** Metres between lines: flat cities need a finer step to show anything. */
function intervalFor(relief) {
  if (relief > 800) return 50;
  if (relief > 300) return 20;
  return 10;
}

/**
 * Contour lines for a bbox, as elements ready for a compacted city file.
 *
 * Every second line is tagged `major`. Only those are drawn on wide crops,
 * where the full set would merge into grey.
 */
export async function contourElements(bbox, { onProgress = () => {} } = {}) {
  const [s, w, n, e] = bbox;
  const west = w - PAD / RES;
  const north = n + PAD / RES;
  const width = Math.ceil((e - w) * RES) + PAD * 2 + 1;
  const height = Math.ceil((n - s) * RES) + PAD * 2 + 1;

  const values = await readHeights({ west, north, width, height }, onProgress);
  // The model measures the surface, roofs and treetops included. Smoothing
  // removes those and leaves the shape of the land.
  blur2({ data: values, width, height }, 3);

  let min = Infinity, max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const interval = intervalFor(max - min);
  onProgress(`elevation ${Math.round(min)} to ${Math.round(max)} m, a line every ${interval} m`);

  const levels = [];
  for (let v = Math.ceil((min + 1) / interval) * interval; v < max; v += interval) levels.push(v);

  const elements = [];
  const trace = contours().size([width, height]);
  for (const level of levels) {
    const contour = level % (interval * 2) === 0 ? 'major' : 'minor';
    const flush = (line) => {
      if (line.length > 1) elements.push({ type: 'way', tags: { contour }, geometry: line });
    };

    for (const ring of trace.contour(values, level).coordinates.flat()) {
      if (ring.length < 25) continue;   // a bump, not terrain

      // Rings also run along the grid's edge to close. Cutting them just
      // outside the bbox leaves only the real lines.
      let line = [];
      for (const [x, y] of ring) {
        const lon = west + (x - 0.5) / RES;
        const lat = north - (y - 0.5) / RES;
        const m = 2 / RES;
        if (lon > w - m && lon < e + m && lat > s - m && lat < n + m) {
          line.push([Number(lon.toFixed(5)), Number(lat.toFixed(5))]);
        } else {
          flush(line);
          line = [];
        }
      }
      flush(line);
    }
  }
  return elements;
}
