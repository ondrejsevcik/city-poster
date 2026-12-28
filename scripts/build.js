#!/usr/bin/env node
/**
 * Build the picker into dist/ as a fully static site.
 *
 * The dev server runs the same sources unbundled. The build exists for the
 * deployed copy: one hashed script instead of ~100 module requests, and only
 * the files the public site needs. City files get a hash in their name too, so
 * browsers can cache them for good (see web/_headers).
 */

import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { build } from 'esbuild';

import { cityIndex, DATA_DIR } from '../src/library.js';

const OUT = 'dist';
await rm(OUT, { recursive: true, force: true });
await mkdir(join(OUT, 'data'), { recursive: true });

// --- Script and styles ------------------------------------------------------
const { metafile } = await build({
  entryPoints: ['web/app.js', 'web/style.css'],
  outdir: join(OUT, 'assets'),
  entryNames: '[name]-[hash]',
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2022', 'safari16.4'],
  metafile: true,
});

const assetUrl = Object.fromEntries(
  Object.entries(metafile.outputs).map(([file, { entryPoint }]) => [
    `/${entryPoint}`, file.slice(OUT.length),
  ])
);

// --- Page -------------------------------------------------------------------
// The import map only serves the unbundled dev version.
let html = (await readFile('web/index.html', 'utf8'))
  .replace(/<!--[\s\S]*?-->\s*/g, '')
  .replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '');
for (const [source, url] of Object.entries(assetUrl)) {
  if (!html.includes(`"${source}"`)) throw new Error(`web/index.html does not load ${source}`);
  html = html.replace(`"${source}"`, `"${url}"`);
}
await writeFile(join(OUT, 'index.html'), html);
await cp('web/_headers', join(OUT, '_headers'));
await cp('web/og-image.png', join(OUT, 'og-image.png'));

// --- City data --------------------------------------------------------------
const cities = [];
for (const city of await cityIndex()) {
  const file = basename(city.url);
  const bytes = await readFile(join(DATA_DIR, file));
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 8);
  const name = file.replace(/\.json/, `-${hash}.json`);
  await writeFile(join(OUT, 'data', name), bytes);
  cities.push({ ...city, url: `/data/${name}` });
}
if (!cities.length) throw new Error('No city data to publish');
await writeFile(join(OUT, 'data/cities.json'), JSON.stringify(cities));
await cp(join(DATA_DIR, 'LICENSE.md'), join(OUT, 'data/LICENSE.md'));

// --- Licences of the bundled packages ---------------------------------------
const packages = new Set(
  Object.keys(metafile.inputs)
    .map((file) => file.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1])
    .filter(Boolean)
);
const licences = await Promise.all([...packages].sort().map(async (name) =>
  `${name}\n\n${await readFile(`node_modules/${name}/LICENSE`, 'utf8')}`));
await writeFile(join(OUT, 'licenses.txt'), licences.join('\n---\n\n'));

console.log(`Built ${OUT}/ with ${cities.map((c) => c.place).join(' · ')}`);
