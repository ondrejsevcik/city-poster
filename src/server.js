#!/usr/bin/env node
/**
 * Local dev server for the picker.
 *
 * Only static files: the picker loads city data and exports posters entirely
 * in the browser. `npm run build` produces the deployed version of the same
 * thing (see scripts/build.js); this serves the sources unbundled instead.
 *
 *   /                   the picker UI
 *   /web/*, /src/*      its modules, shared with the CLI
 *   /node_modules/*     d3-geo, resolved through the import map in index.html
 *   /data/cities.json   list of locally downloaded cities
 *   /data/*             the city files themselves
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, sep } from 'node:path';

import { cityIndex } from './library.js';

const PORT = Number(process.env.PORT ?? 5173);
// Not reachable from other machines unless asked for, e.g. HOST=0.0.0.0.
const HOST = process.env.HOST ?? 'localhost';
const ROOT = process.cwd();
const PUBLIC_DIRS = ['web', 'src', 'node_modules', 'data'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.gz': 'application/gzip',
};

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': type });
  res.end(body);
}

const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);

    if (path === '/data/cities.json') {
      return send(res, 200, JSON.stringify(await cityIndex()), MIME['.json']);
    }

    // join() resolves any "..", so checking the result is enough to keep
    // requests inside the public directories.
    const file = join(ROOT, path === '/' ? 'web/index.html' : path);
    if (!PUBLIC_DIRS.some((dir) => file.startsWith(join(ROOT, dir) + sep))) {
      return send(res, 404, 'Not found');
    }
    send(res, 200, await readFile(file), MIME[extname(file)] ?? 'application/octet-stream');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') return send(res, 404, 'Not found');
    if (err instanceof URIError) return send(res, 400, 'Bad request');
    console.error(err);
    send(res, 500, 'Internal error');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  city-poster picker  →  http://localhost:${PORT}\n`);
});
