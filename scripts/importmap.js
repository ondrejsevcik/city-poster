#!/usr/bin/env node
/**
 * Regenerate the import map in web/index.html.
 *
 * The picker runs without a bundler, importing the same src/ modules the CLI
 * uses. That means the browser needs a map from bare specifiers ("d3-geo") to
 * real URLs — and it needs the TRANSITIVE closure, because specifiers resolve
 * lazily per module. Missing one shows up only as a runtime 404.
 *
 * Run after changing dependencies:  npm run importmap
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

const ROOTS = ['d3-geo'];

function entryFor(pkg) {
  const meta = JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, 'utf8'));
  return `node_modules/${pkg}/${meta.module ?? meta.main ?? 'index.js'}`;
}

const visited = new Set();
const bare = new Set();

function walk(file) {
  if (visited.has(file) || !existsSync(file)) return;
  visited.add(file);

  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/from\s+["']([^"']+)["']/g)) {
    const spec = m[1];
    if (spec.startsWith('.')) {
      let resolved = join(dirname(file), spec);
      if (!resolved.endsWith('.js')) resolved += '.js';
      walk(resolved);
    } else {
      bare.add(spec);
    }
  }
}

for (const root of ROOTS) {
  bare.add(root);
  walk(entryFor(root));
}

// Walking a package can reveal further bare specifiers, so iterate to a fixpoint.
let changed = true;
while (changed) {
  changed = false;
  for (const pkg of [...bare]) {
    if (!existsSync(`node_modules/${pkg}`)) continue;
    const entry = entryFor(pkg);
    if (!visited.has(entry)) {
      walk(entry);
      changed = true;
    }
  }
}

const imports = {};
for (const pkg of [...bare].sort()) {
  if (existsSync(`node_modules/${pkg}`)) imports[pkg] = '/' + entryFor(pkg);
}

const json = JSON.stringify({ imports }, null, 2)
  .split('\n')
  .map((l, i) => (i === 0 ? l : l))
  .join('\n');

const htmlPath = 'web/index.html';
const html = readFileSync(htmlPath, 'utf8');
const updated = html.replace(
  /<script type="importmap">[\s\S]*?<\/script>/,
  `<script type="importmap">\n${json}\n</script>`
);

if (!html.includes('<script type="importmap">')) {
  console.error('Could not find a <script type="importmap"> block to replace.');
  process.exit(1);
}

writeFileSync(htmlPath, updated);
console.log(`Updated ${htmlPath} with ${Object.keys(imports).length} mappings:`);
for (const [k, v] of Object.entries(imports)) console.log(`  ${k} -> ${v}`);
