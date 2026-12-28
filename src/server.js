#!/usr/bin/env node
/**
 * Dev server for the interactive poster picker.
 *
 * Serves:
 *   /                 the picker UI
 *   /web/*            its static assets
 *   /node_modules/*   d3-geo, so the browser can import the same projection
 *                     code the CLI uses (no build step, native ES modules)
 *   /api/cities       list of locally downloaded cities
 *   /api/city/:slug   a city's compacted OSM data
 *   /api/export       POST framing -> renders and returns a PNG or PDF
 *
 * The point of routing export through the server is that the browser preview
 * and the final file are then produced by the same code, so what you frame is
 * exactly what you get.
 */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';

import { listCities, loadCity, citySlug } from './library.js';
import { toFeatureGroups } from './geometry.js';
import { getStyle, STYLES } from './styles.js';
import { renderPoster, getPaperSize, formatCoord, PAPER_SIZES } from './render.js';

const PORT = Number(process.env.PORT ?? 5173);
const ROOT = process.cwd();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.pdf': 'application/pdf',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': MIME['.json'] });
}

/**
 * Serve a file from disk, refusing anything that escapes the project root.
 * This is a local dev server, but path traversal is cheap to prevent.
 */
async function serveFile(res, relPath) {
  const full = join(ROOT, normalize(relPath).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(ROOT)) return send(res, 403, 'Forbidden');
  if (!existsSync(full)) return send(res, 404, 'Not found');

  const info = await stat(full);
  if (!info.isFile()) return send(res, 404, 'Not found');

  const body = await readFile(full);
  send(res, 200, body, {
    'Content-Type': MIME[extname(full)] ?? 'application/octet-stream',
  });
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

/**
 * Compose a poster SVG from an explicit framing. Shared by the export route;
 * the browser runs the equivalent logic client-side for the live preview.
 */
async function composeFromRequest(opts) {
  const {
    city, center, span, style: styleName, size: sizeName,
    layers, title, subtitle, coords = true, frame = true, fade = 0.18,
  } = opts;

  const style = getStyle(styleName ?? 'nordic');
  const size = getPaperSize(sizeName ?? '50x70');
  const record = await loadCity(city);

  // Recompute the viewport aspect exactly as render.js lays it out, so the
  // crop the user framed is the crop they receive.
  const [W, H] = size;
  const m = W * 0.06;
  const titleBlockH = W * 0.098 * 1.05 + W * 0.036 * 2.5 + W * 0.026 * 2.4;
  const mapAspect = (W - m * 2) / (H - m * 2 - titleBlockH);

  const [cLat, cLon] = center;
  const cosLat = Math.cos((cLat * Math.PI) / 180);
  const lonSpan = (span * mapAspect) / cosLat;
  const bbox = [
    cLat - span / 2,
    cLon - lonSpan / 2,
    cLat + span / 2,
    cLon + lonSpan / 2,
  ];

  const bboxSpan = (bbox[2] - bbox[0]) + (bbox[3] - bbox[1]);
  const featureGroups = toFeatureGroups(record.elements, {
    maxAreaSpan: bboxSpan * 1.5,
  });

  const svg = renderPoster({
    featureGroups,
    bbox,
    style,
    size,
    title: title ?? record.place.split(',')[0].trim(),
    subtitle: subtitle ?? (record.place.includes(',')
      ? record.place.split(',').pop().trim()
      : null),
    coordsLabel: coords
      ? `${formatCoord(cLat, 'N', 'S')} / ${formatCoord(cLon, 'E', 'W')}`
      : null,
    layers: layers ?? ['motorway', 'primary', 'secondary', 'minor', 'rail', 'water', 'waterway', 'green'],
    frame,
    fade,
    fontFamily: 'Helvetica Neue, Helvetica, Arial, sans-serif',
  });

  return { svg, size, style };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname;

  try {
    // --- API ------------------------------------------------------------
    if (path === '/api/cities') {
      const cities = await listCities();
      return sendJson(res, 200, {
        cities,
        styles: Object.fromEntries(
          Object.entries(STYLES).map(([k, v]) => [k, {
            name: v.name, description: v.description,
            background: v.background, ink: v.ink,
          }])
        ),
        sizes: PAPER_SIZES,
      });
    }

    if (path.startsWith('/api/city/')) {
      const slug = decodeURIComponent(path.slice('/api/city/'.length));
      const record = await loadCity(slug);
      return sendJson(res, 200, record);
    }

    if (path === '/api/export' && req.method === 'POST') {
      const opts = await readBody(req);
      const { svg, size } = await composeFromRequest(opts);
      const format = opts.format ?? 'png';
      const dpi = Number(opts.dpi ?? 300);

      if (format === 'svg') {
        return send(res, 200, svg, {
          'Content-Type': MIME['.svg'],
          'Content-Disposition': `attachment; filename="${citySlug(opts.city)}.svg"`,
        });
      }

      const sharp = (await import('sharp')).default;
      const pxW = Math.round((size[0] / 25.4) * dpi);
      const pxH = Math.round((size[1] / 25.4) * dpi);

      const png = await sharp(Buffer.from(svg), {
        density: dpi, limitInputPixels: false, unlimited: true,
      })
        .resize(pxW, pxH, { fit: 'fill' })
        .png({ compressionLevel: 9 })
        .toBuffer();

      if (format === 'png') {
        return send(res, 200, png, {
          'Content-Type': MIME['.png'],
          'Content-Disposition':
            `attachment; filename="${citySlug(opts.city)}-${dpi}dpi.png"`,
        });
      }

      if (format === 'pdf') {
        const { buildImagePdf } = await import('./pdf.js');
        const { style } = await composeFromRequest(opts);
        const { data, info } = await sharp(Buffer.from(svg), {
          density: dpi, limitInputPixels: false, unlimited: true,
        })
          .resize(pxW, pxH, { fit: 'fill' })
          .flatten({ background: style.background })
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });

        const pdf = buildImagePdf({
          rgb: data, width: info.width, height: info.height,
          pageWidthMm: size[0], pageHeightMm: size[1],
        });

        return send(res, 200, pdf, {
          'Content-Type': MIME['.pdf'],
          'Content-Disposition': `attachment; filename="${citySlug(opts.city)}.pdf"`,
        });
      }

      return sendJson(res, 400, { error: `Unknown format: ${format}` });
    }

    // --- Static -----------------------------------------------------------
    if (path === '/') return serveFile(res, 'web/index.html');
    if (path.startsWith('/web/') ||
        path.startsWith('/src/') ||
        path.startsWith('/node_modules/')) {
      return serveFile(res, path.slice(1));
    }

    send(res, 404, 'Not found');
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`\n  city-poster picker  →  http://localhost:${PORT}\n`);
});
