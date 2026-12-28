#!/usr/bin/env node
/**
 * city-poster CLI.
 *
 * Pipeline:
 *   place name -> geocode -> bbox -> Overpass query -> GeoJSON
 *   -> Mercator projection -> SVG -> (optional) PNG raster
 */

import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

import { geocode, buildQuery, runQuery } from './overpass.js';
import { toFeatureGroups, ALL_LAYERS } from './geometry.js';
import { getStyle, STYLES } from './styles.js';
import { renderPoster, getPaperSize, formatCoord, PAPER_SIZES } from './render.js';

const DEFAULT_LAYERS = ['motorway', 'primary', 'secondary', 'minor', 'rail', 'water', 'waterway', 'green'];

/** The value after a flag. Negative numbers are values; other flags are not. */
function flagValue(argv, i) {
  const value = argv[i + 1];
  if (value === undefined || /^-(-|[a-z]$)/i.test(value)) {
    throw new Error(`${argv[i]} needs a value`);
  }
  return value;
}

function parseNumber(flag, text, min, max) {
  const n = text.trim() === '' ? NaN : Number(text);
  if (!(n >= min && n <= max)) {
    throw new Error(`${flag} must be a number from ${min} to ${max}, got "${text}"`);
  }
  return n;
}

function parseCenter(text) {
  const parts = text.split(',');
  if (parts.length !== 2 || parts.some((p) => p.trim() === '')) {
    throw new Error(`--center must be <lat,lon> without spaces, e.g. 47.2683,11.3913. Got "${text}"`);
  }
  // Mercator stops short of the poles.
  return [parseNumber('--center latitude', parts[0], -85, 85),
          parseNumber('--center longitude', parts[1], -180, 180)];
}

const parseSpan = (text) => parseNumber('--span', text, 0.001, 10);

function parseArgs(argv) {
  const args = {
    city: null,
    title: null,
    subtitle: null,
    size: '50x70',
    dpi: 300,
    style: 'nordic',
    layers: null,
    buildings: false,
    paths: false,
    contours: false,
    zoom: 1.0,
    span: null,
    center: null,
    out: 'output',
    png: true,
    pdf: false,
    coords: true,
    frame: true,
    fade: 0.18,
    font: 'Helvetica Neue, Helvetica, Arial, sans-serif',
    cache: true,
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => flagValue(argv, i++);

    switch (arg) {
      case '--city': case '-c':      args.city = next(); break;
      case '--title':                args.title = next(); break;
      case '--subtitle':             args.subtitle = next(); break;
      case '--size': case '-s':      args.size = next(); break;
      case '--dpi':                  args.dpi = parseNumber(arg, next(), 10, 1200); break;
      case '--style':                args.style = next(); break;
      case '--layers':               args.layers = next().split(',').map((s) => s.trim()); break;
      case '--buildings':            args.buildings = true; break;
      case '--paths':                args.paths = true; break;
      case '--contours':             args.contours = true; break;
      case '--zoom': case '-z':      args.zoom = parseNumber(arg, next(), 0.01, 1000); break;
      case '--span':                 args.span = parseSpan(next()); break;
      case '--center':               args.center = parseCenter(next()); break;
      case '--out': case '-o':       args.out = next(); break;
      case '--no-png':               args.png = false; break;
      case '--pdf':                  args.pdf = true; break;
      case '--no-coords':            args.coords = false; break;
      case '--no-frame':             args.frame = false; break;
      case '--fade':                 args.fade = parseNumber(arg, next(), 0, 1); break;
      case '--no-fade':              args.fade = 0; break;
      case '--font':                 args.font = next(); break;
      case '--no-cache':             args.cache = false; break;
      case '--help': case '-h':      args.help = true; break;
      default:
        if (arg.startsWith('-')) throw new Error(`Unknown flag: ${arg}`);
        if (args.city) throw new Error(`Unexpected "${arg}". Put names with spaces in quotes: "New York, USA"`);
        args.city = arg;
    }
  }
  return args;
}

function usage() {
  return `
city-poster — generate print-ready city map posters from OpenStreetMap

USAGE
  node src/cli.js fetch "Innsbruck, Austria"     download once, work offline
  node src/cli.js contours "Innsbruck, Austria"  add terrain to a downloaded city
  node src/cli.js list                           show downloaded cities
  node src/cli.js --city "Innsbruck, Austria"    render a poster

REQUIRED
  --city, -c <name>     Place to map. Anything Nominatim understands.
                        Uses data/<city>.json.gz if present, else queries Overpass.

FRAMING
  --center <lat,lon>    Centre point of the crop.
  --span <degrees>      Crop height in degrees of latitude. Absolute and
                        portable — prefer this over --zoom.
                        Rough guide: 0.03 tight centre, 0.06 city, 0.12 metro.
  --zoom, -z <factor>   Zoom relative to the source bbox. Convenient, but means
                        different things for geocoded vs downloaded data.

OUTPUT
  --size, -s <size>     ${Object.keys(PAPER_SIZES).join(', ')}   (default 50x70)
  --dpi <n>             Raster resolution. 300 for print, 96 for screen. (default 300)
  --out, -o <dir>       Output directory. (default output)
  --pdf                 Also write a print-ready PDF at the exact trim size.
  --no-png              Only emit SVG (fast, vector-only).

STYLE
  --style <name>        ${Object.keys(STYLES).join(', ')}   (default nordic)
  --layers <a,b,c>      Explicit layer list. Available:
                        ${ALL_LAYERS.join(', ')}
  --buildings           Include building footprints. Much slower, much richer.
  --paths               Include footpaths and tracks.
  --contours            Include terrain contours. Needs a city fetched with
                        --contours, or run "contours" on one you have.
  --font <family>       CSS font-family for the title block.

TEXT
  --title <text>        Override the big title. (defaults to city name)
  --subtitle <text>     Override the country line.
  --no-coords           Hide the lat/lon line.
  --no-frame            Hide the double border rule.
  --fade <0..1>         How much of the map's lower edge dissolves into the
                        background above the title. (default 0.18)
  --no-fade             Hard edge instead of a gradient.

EXAMPLES
  # Reproduce the reference poster
  node src/cli.js -c "Innsbruck, Austria" --center 47.2683,11.3913 --span 0.055

  # Dark version for screen
  node src/cli.js -c "Tallinn, Estonia" --style midnight --dpi 96

  # Big print-ready PDF of the old town
  node src/cli.js -c "Prague, Czechia" --center 50.0875,14.4213 --span 0.04 \\
    -s 70x100 --pdf
`;
}

/**
 * Scale a bbox about its centre.
 *
 * Note the cos(latitude) correction on longitude: one degree of longitude is
 * only cos(lat) as wide as one degree of latitude. Without this, posters of
 * northern cities come out visibly stretched horizontally — at Innsbruck's
 * 47°N a degree of longitude is only 68% the width of a degree of latitude.
 */
function adjustBbox(bbox, zoom, center, aspectRatio, spanDeg = null) {
  const [s, w, n, e] = bbox;

  const cLat = center ? center[0] : (s + n) / 2;
  const cLon = center ? center[1] : (w + e) / 2;

  // --span is absolute: the exact height of the crop in degrees of latitude.
  // Prefer it over --zoom, which is relative to whatever bbox we started from
  // and therefore means different things for a geocoded bbox vs a downloaded
  // one. The interactive picker always emits --span for this reason.
  let latSpan;
  if (spanDeg) {
    latSpan = spanDeg;
  } else {
    latSpan = (n - s) / zoom;
  }

  const cosLat = Math.cos((cLat * Math.PI) / 180);

  // Match the bbox's aspect to the map viewport's, so the projection fills the
  // frame without letterboxing. aspectRatio is width/height in output units.
  let lonSpan = (latSpan * aspectRatio) / cosLat;

  return [
    cLat - latSpan / 2,
    cLon - lonSpan / 2,
    cLat + latSpan / 2,
    cLon + lonSpan / 2,
  ];
}

/** Cache Overpass responses on disk — they are slow and rate-limited. */
async function cachedQuery(query, useCache, log) {
  const cacheDir = join(process.cwd(), '.cache');
  const key = createHash('sha256').update(query).digest('hex').slice(0, 16);
  const cachePath = join(cacheDir, `${key}.json`);

  if (useCache && existsSync(cachePath)) {
    log(`cache hit (${key})`);
    return JSON.parse(await readFile(cachePath, 'utf8'));
  }

  const result = await runQuery(query, { onProgress: log });

  if (useCache) {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(cachePath, JSON.stringify(result));
    log(`cached as ${key}`);
  }
  return result;
}

const log = (msg) => console.log(`  ${msg}`);
const step = (msg) => console.log(`\n▸ ${msg}`);

/** `fetch <city>` — download a city's OSM data into data/ for offline use. */
async function cmdFetch(argv) {
  const { fetchCity } = await import('./library.js');

  let place = null;
  const opts = { padding: 1.4, buildings: true };
  for (let i = 3; i < argv.length; i++) {
    switch (argv[i]) {
      case '--padding':      opts.padding = parseNumber('--padding', flagValue(argv, i++), 0.1, 10); break;
      case '--center':       opts.center = parseCenter(flagValue(argv, i++)); break;
      case '--span':         opts.span = parseSpan(flagValue(argv, i++)); break;
      case '--no-buildings': opts.buildings = false; break;
      case '--contours':     opts.contours = true; break;
      default:
        if (argv[i].startsWith('-')) throw new Error(`Unknown flag: ${argv[i]}`);
        if (place) throw new Error(`Unexpected "${argv[i]}". Put names with spaces in quotes: "New York, USA"`);
        place = argv[i];
    }
  }
  if (!place) throw new Error('Usage: node src/cli.js fetch "City, Country" [--span 0.09]');

  step(`Downloading ${place}`);
  await fetchCity(place, { ...opts, onProgress: log });
  console.log('\n✓ saved — renders from this city are now offline and instant\n');
}

/** `contours <city>` — add terrain contours to a downloaded city. */
async function cmdContours(argv) {
  const { addContours } = await import('./library.js');
  if (argv.length !== 4) throw new Error('Usage: node src/cli.js contours "City, Country"');
  step(`Adding contours to ${argv[3]}`);
  await addContours(argv[3], { onProgress: log });
  console.log('\n✓ saved — render with --contours\n');
}

/** `list` — show downloaded cities. */
async function cmdList() {
  const { listCities } = await import('./library.js');
  const cities = await listCities();

  if (!cities.length) {
    console.log('\nNo cities downloaded yet.\n\n  node src/cli.js fetch "Innsbruck, Austria"\n');
    return;
  }

  console.log('\nDownloaded cities:\n');
  for (const c of cities) {
    console.log(`  ${c.slug.padEnd(20)} ${String(c.elements).padStart(8)} elements   ${c.displayName}`);
  }
  console.log();
}

async function main() {
  const argv = process.argv;
  const sub = argv[2];

  if (sub === 'fetch') return cmdFetch(argv);
  if (sub === 'contours') return cmdContours(argv);
  if (sub === 'list') return cmdList();

  const args = parseArgs(argv);

  if (args.help || !args.city) {
    console.log(usage());
    process.exit(args.help ? 0 : 1);
  }

  const t0 = Date.now();

  // --- Resolve style, size, layers ---------------------------------------
  const style = getStyle(args.style);
  const size = getPaperSize(args.size);

  let layers = args.layers ?? [...DEFAULT_LAYERS];
  if (args.buildings && !layers.includes('building')) layers.push('building');
  if (args.paths && !layers.includes('path')) layers.push('path');
  if (args.contours && !layers.includes('contour')) layers.push('contour');

  const unknown = layers.filter((l) => !ALL_LAYERS.includes(l));
  if (unknown.length) throw new Error(`Unknown layers: ${unknown.join(', ')}`);

  // --- Locate the city ----------------------------------------------------
  // Prefer local data when we have it: no network, no rate limits, instant.
  const { loadCity, cityPath, citySlug } = await import('./library.js');
  const useLocal = Boolean(cityPath(args.city));

  let place;
  let localRecord = null;

  if (useLocal) {
    step(`Loading local data for "${args.city}"`);
    localRecord = await loadCity(args.city);
    log(localRecord.displayName);
    log(`${localRecord.elements.length} elements, fetched ${localRecord.fetchedAt.slice(0, 10)}`);
    place = {
      displayName: localRecord.displayName,
      lat: localRecord.center[0],
      lon: localRecord.center[1],
      bbox: localRecord.bbox,
    };
  } else {
    step(`Geocoding "${args.city}"`);
    place = await geocode(args.city);
    log(place.displayName);
    log(`centre ${place.lat.toFixed(4)}, ${place.lon.toFixed(4)}`);
  }

  // --- Framing ------------------------------------------------------------
  // The map viewport's aspect ratio, accounting for the title block below it.
  const [W, H] = size;
  const m = W * 0.06;
  const titleBlockH = W * 0.098 * 1.05 + W * 0.036 * 2.5 + W * 0.026 * 2.4;
  const mapAspect = (W - m * 2) / (H - m * 2 - titleBlockH);

  const bbox = adjustBbox(place.bbox, args.zoom, args.center, mapAspect, args.span);
  log(`bbox S${bbox[0].toFixed(4)} W${bbox[1].toFixed(4)} N${bbox[2].toFixed(4)} E${bbox[3].toFixed(4)}`);

  if (localRecord) {
    const [s, w, n, e] = localRecord.bbox;
    if (bbox[0] >= n || bbox[2] <= s || bbox[1] >= e || bbox[3] <= w) {
      throw new Error(
        `That crop is outside the downloaded area ` +
        `(latitude ${s.toFixed(3)} to ${n.toFixed(3)}, longitude ${w.toFixed(3)} to ${e.toFixed(3)}).`
      );
    }
    const slack = 1e-6;
    if (bbox[0] < s - slack || bbox[2] > n + slack || bbox[1] < w - slack || bbox[3] > e + slack) {
      log('note: the crop reaches past the downloaded area, so its edges will be empty');
    }
  }

  // --- Source the OSM elements -------------------------------------------
  // With local data we already hold every layer for a generous bbox, so
  // reframing is pure computation. Elements outside the crop are harmless:
  // render.js skips them.
  let osm;
  if (useLocal) {
    step('Using local data (no network)');
    osm = { elements: localRecord.elements };
    const missing = layers.filter((l) => !localRecord.layers.includes(l));
    if (missing.length) {
      // Rendering anyway would leave out the very thing that was asked for.
      const noun = (l) => ({ building: 'buildings', path: 'paths', contour: 'contours' })[l] ?? l;
      const fix = missing.every((l) => l === 'contour') ? 'contours' : 'fetch';
      throw new Error(
        `${localRecord.place} was downloaded without ${missing.map(noun).join(', ')}. ` +
        `Leave that out, or add it with:  node src/cli.js ${fix} "${localRecord.place}"`
      );
    }
  } else {
    if (layers.includes('contour')) {
      throw new Error(`Contours need a downloaded city:  node src/cli.js fetch "${args.city}" --contours`);
    }
    step(`Fetching OSM data (${layers.length} layers)`);
    if (layers.includes('building')) {
      log('buildings enabled — this can take a minute');
    }
    log(`tip: "node src/cli.js fetch \\"${args.city}\\"" downloads once for instant reruns`);
    const query = buildQuery(layers, bbox);
    osm = await cachedQuery(query, args.cache, log);
  }

  // --- Convert ------------------------------------------------------------
  step('Projecting geometry');
  const featureGroups = toFeatureGroups(osm.elements ?? [], { bbox: localRecord?.bbox ?? bbox });
  let total = 0;
  for (const [layer, feats] of [...featureGroups].sort()) {
    log(`${layer.padEnd(11)} ${String(feats.length).padStart(7)} features`);
    total += feats.length;
  }
  if (total === 0) {
    throw new Error('No features returned. Try a lower --zoom or a different --city.');
  }

  // --- Render SVG ---------------------------------------------------------
  step('Composing SVG');
  const centerLat = (bbox[0] + bbox[2]) / 2;
  const centerLon = (bbox[1] + bbox[3]) / 2;

  const title = args.title ?? args.city.split(',')[0].trim();
  const subtitle = args.subtitle ?? (args.city.includes(',')
    ? args.city.split(',').pop().trim()
    : null);

  const svg = renderPoster({
    featureGroups,
    bbox,
    style,
    size,
    title,
    subtitle,
    coordsLabel: args.coords
      ? `${formatCoord(centerLat, 'N', 'S')} / ${formatCoord(centerLon, 'E', 'W')}`
      : null,
    layers,
    frame: args.frame,
    fade: args.fade,
    fontFamily: args.font,
  });

  // --- Write --------------------------------------------------------------
  await mkdir(args.out, { recursive: true });
  const slug = citySlug(/[\p{L}\p{N}]/u.test(title) ? title : args.city);
  const base = `${slug}-${args.style}-${args.size}`;

  const svgPath = join(args.out, `${base}.svg`);
  await writeFile(svgPath, svg);
  const kb = (Buffer.byteLength(svg) / 1024).toFixed(0);
  log(`${svgPath}  (${kb} KB)`);

  if (args.png || args.pdf) {
    step(`Rasterizing at ${args.dpi} DPI`);
    // mm -> px:  mm / 25.4 mm-per-inch * dots-per-inch
    const pxW = Math.round((size[0] / 25.4) * args.dpi);
    const pxH = Math.round((size[1] / 25.4) * args.dpi);
    log(`${pxW} x ${pxH} px`);

    const sharp = (await import('sharp')).default;
    // sharp guards against decompression bombs with a ~268MP ceiling, but its
    // SVG input check trips well before that. A 50x70cm poster at 300 DPI is
    // ~49MP, which is entirely legitimate here, so we lift the limit.
    // `limitInputPixels: false` disables the check for these pipelines only.
    if (args.png) {
      const pngPath = join(args.out, `${base}-${args.dpi}dpi.png`);
      await sharp(Buffer.from(svg), {
        density: args.dpi,
        limitInputPixels: false,
        unlimited: true,
      })
        .resize(pxW, pxH, { fit: 'fill' })
        .png({ compressionLevel: 9 })
        .toFile(pngPath);

      log(pngPath);
    }

    if (args.pdf) {
      step('Writing PDF');
      const { buildImagePdf } = await import('./pdf.js');

      // Flatten onto the style's background before dropping alpha, or any
      // transparency composites against black in the PDF.
      const { data, info } = await sharp(Buffer.from(svg), {
        density: args.dpi,
        limitInputPixels: false,
        unlimited: true,
      })
        .resize(pxW, pxH, { fit: 'fill' })
        .flatten({ background: style.background })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const pdf = Buffer.concat(buildImagePdf({
        deflated: [deflateSync(data, { level: 9 })],
        width: info.width,
        height: info.height,
        pageWidthMm: size[0],
        pageHeightMm: size[1],
      }));

      const pdfPath = join(args.out, `${base}.pdf`);
      await writeFile(pdfPath, pdf);
      log(`${pdfPath}  (${(pdf.length / 1024 / 1024).toFixed(1)} MB)`);
    }
  }

  console.log(`\n✓ done in ${((Date.now() - t0) / 1000).toFixed(1)}s\n`);
}

main().catch((err) => {
  console.error(`\n✗ ${err.message}\n`);
  process.exit(1);
});
