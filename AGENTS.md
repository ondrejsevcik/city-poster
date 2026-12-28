# city-poster

Generates print-ready city map posters from OpenStreetMap data, in the style of
the Scandinavian monochrome map poster. A Node CLI, plus a static browser picker
at city-poster.ondrejsevcik.com. Only the deployed picker has a build step.

Target output: **50×70 cm at 300 DPI** (5906 × 8268 px), plus vector SVG and a
PDF sized to exact trim.

## Architecture

```
src/
  cli.js        Entry point. Subcommands: fetch, list, (default) render.
  library.js    Local city data: download once to data/, work offline after.
  compact.js    Shrinks downloaded data before it is written.
  overpass.js   Overpass API client + Nominatim geocoding. Mirror rotation.
  coastline.js  Builds sea polygons from coastline ways.
  contours.js   Terrain contour lines from elevation data. CLI only.
  geometry.js   OSM elements -> GeoJSON -> projected SVG path data.
  styles.js     Visual styles. Stroke widths in MILLIMETRES, plus draw order.
  render.js     SVG composition: map viewport + typography + frame + credit.
  pdf.js        Minimal hand-written PDF writer (embeds the rendered raster).
                Shared with the browser, so no Node APIs.
  server.js     Local dev server for the picker. Static files only.
web/            Picker UI. Imports the same src/ modules in the browser.
  export.js     PNG/PDF export in the browser, drawn in strips.
  _headers      Response headers Cloudflare applies (CSP, caching).
scripts/
  build.js      Bundles the picker and city data into dist/ for deployment.
wrangler.jsonc  Cloudflare Workers static-assets config. No Worker script.
```

Pipeline:

```
place -> geocode -> bbox -> Overpass (or local data/) -> GeoJSON
      -> d3-geo Mercator fitted to bbox -> SVG (mm units) -> PNG / PDF
```

## Commands

```bash
# Download a city once; all later renders are offline and instant (~0.3s)
node src/cli.js fetch "Innsbruck, Austria" --center 47.2683,11.3913 --span 0.09
node src/cli.js contours "Innsbruck, Austria"   # optional: add terrain lines
node src/cli.js list

# Render
node src/cli.js -c "Innsbruck, Austria" --center 47.2683,11.3913 --span 0.055

# Print output
node src/cli.js -c "Innsbruck, Austria" --center 47.2683,11.3913 --span 0.055 \
  --dpi 300 --pdf -o output/print
```

## City data

Nine cities are committed to `data/` so the project works straight after
cloning, with no network. They are listed below; **Innsbruck** is the default.
Anything else is downloaded with `fetch` and stays local — `.gitignore` ignores
`data/*` except those files and `data/LICENSE.md`.
To publish another city, add it to the allow-list in `.gitignore`.

Files are written as `data/<slug>.json.gz`; plain `.json` from older downloads
is still read (`library.js:cityPath()` prefers `.gz`). Before gzip, data is
compacted on write (`src/compact.js`):
- coordinates stored as `[lon, lat]` arrays, not `{lat, lon}` objects — about
  22 bytes per point instead of 42, and a dense capital carries over a million
- rounded to 6 decimals (~11 cm; a poster resolves ~2 m per pixel)
- non-rendering tags dropped (address tags alone were ~65k entries per city)

Compaction cuts size by roughly two thirds, gzip by another ~5×. Both were
verified to give **byte-identical** SVG output. `geometry.js:normalizeCoords()`
accepts both coordinate shapes, since live Overpass responses still arrive as
objects.

| City | raw | gzipped |
|---|---|---|
| Brno, Czechia | 24.4 MB | 4.6 MB |
| Copenhagen, Denmark | 26.8 MB | 5.2 MB |
| Innsbruck, Austria | 13.5 MB | 2.7 MB |
| New York, USA | 35.5 MB | 6.3 MB |
| Ostrava, Czechia | 14.3 MB | 2.7 MB |
| Prague, Czechia | 50.1 MB | 9.7 MB |
| Sydney, Australia | 20.5 MB | 3.8 MB |
| Tallinn, Estonia | 22.3 MB | 4.5 MB |
| Vienna, Austria | 53.1 MB | 10.2 MB |

The data is © OpenStreetMap contributors under the ODbL (`data/LICENSE.md`).
`render.js` puts that credit on every poster by default; keep it there.

### Fetch parameters that frame well

Spans are sized per city, not fixed: a value that frames Prague's core would
show mostly farmland around Ostrava, or only midtown for New York. Very large
extents (New York, Sydney) are best fetched **without buildings** — the
footprint count dominates the download for little gain at poster scale.

| City | center | span | buildings |
|---|---|---|---|
| Innsbruck, Austria | `47.2683,11.3913` | `0.09` | yes |
| Prague, Czechia | `50.0755,14.4378` | `0.11` | yes |
| Tallinn, Estonia | `59.4370,24.7536` | `0.10` | yes |
| Vienna, Austria | `48.2082,16.3738` | `0.10` | yes |
| Copenhagen, Denmark | `55.6761,12.5683` | `0.09` | yes |
| Brno, Czechia | `49.1951,16.6068` | `0.09` | yes |
| Ostrava, Czechia | `49.8209,18.2625` | `0.09` | yes |
| New York, USA | `40.7300,-73.9800` | `0.16` | **no** |
| Sydney, Australia | `-33.8688,151.2093` | `0.14` | **no** |

## Non-obvious things that will bite you

**Ring winding order.** d3-geo treats GeoJSON polygons as *spherical*, so a
ring's winding decides which side is the interior. OSM makes no winding
guarantee. A ring wound the wrong way is read as "the entire globe except this
pond" — it projects to coordinates in the millions and floods the poster with
solid grey. `toClockwise()` in `geometry.js` normalises this. The same trap hit
the bbox polygon in `buildProjection()` and collapsed the whole map to one pixel.

**Stroke widths are in mm, not px.** This is what makes the design
resolution-independent — a 0.3 mm hairline is 0.3 mm at any DPI. Never convert
these to pixels.

**Prefer `--span` over `--zoom`.** `--zoom` is relative to whatever source bbox
is in play, which differs between a geocoded bbox and a downloaded one, so the
same value silently means different crops. `--span` is absolute degrees of
latitude.

**Overpass mirrors fail often**, including returning HTTP 200 with an empty
element list (a stale/uninitialised database). `runQuery` treats an empty
response as mirror failure; `fetchCity` refuses to persist one. Do not weaken
these guards — a blank data file silently shadows the live path forever. If
*every* mirror fails to connect at once, suspect the local network (VPN, proxy,
firewall) before assuming Overpass is down.

**One `<path>` per layer.** All features in a layer are concatenated into a
single `d` string. With 18k buildings as separate elements, renderers crawl.

**Oversized areas are dropped** (>1.5× the crop). An alpine `landuse=forest`
relation can be larger than the map and contributes only a flat grey wash.
Water is exempt: a river polygon is far longer than the map, and dropping it
once erased the Danube from Vienna and the Vltava from tight Prague crops.

**Contours are stored in the city file**, computed once by `contours.js` from the
Copernicus GLO-30 model. Its licence requires the credit `render.js` adds
whenever the layer is drawn, and the notices in `data/LICENSE.md`. The model
includes roofs and treetops, hence the blur. Only Innsbruck has them; for flat
cities they add nothing.

**`toFeatureGroups()` must not depend on the crop.** The picker calls it once per
city. Anything crop-specific (skipping what is out of view, oversized areas,
fine contours) belongs in `isVisible()` in `render.js`.

**The sea has no polygon in OSM**, only `natural=coastline` ways with water on
their right. `coastline.js` closes them along the download's bbox, which is why
`toFeatureGroups()` needs that `bbox`. Never reverse a coastline way. If a line
ends inside the bbox, the data is incomplete and no sea is drawn at all.

## Reference poster findings

The reference (`INNSBRUCK / AUSTRIA / 47.268°N / 11.391°E`) was analysed at
pixel level:

- **No building footprints.** Blocks are hollow; the fine detail inside them is
  service roads and driveways. Do *not* pass `--buildings` to match it.
- Ink coverage ≈ **3.75%** of the map area (measured luminance < 128).
- It includes footpaths/tracks, which we can only match where the local data
  includes the `path` layer.
- The wispy terrain contours in the upper left are **elevation data**, not OSM.
  `--contours` draws them.
- The `+ / −` box in its corner reveals it was a screenshot of an interactive
  map widget.

Closest match: `--center 47.2683,11.3913 --span 0.055 --contours` (no `--buildings`).

## Interactive picker

```bash
npm start        # http://localhost:5173
```

Drag the map to reposition, `+`/`−` to zoom, then Download PDF/PNG/SVG. The
preview imports the same `src/` modules as the CLI, so it is the real poster,
not an approximation — there is one renderer of record. Opens on Innsbruck.

Runs without a bundler via an import map in `web/index.html`. That map needs the
*transitive* closure of bare specifiers (a missing entry appears only as a
runtime 404), so regenerate it after changing dependencies:

```bash
npm run importmap
```

The import map is for the dev server only. The deployed site is bundled:

```bash
npm run build       # writes dist/
npx wrangler dev    # serves dist/ with the production headers
```

- Export never allocates a full-size canvas. iOS Safari caps a canvas at
  16.7 MP and 50×70 at 300 DPI is 49 MP, so `export.js` draws strips and streams
  them through `CompressionStream`.
- City files are served as plain `.gz` and unpacked in `app.js`. Cloudflare
  rejects assets over 25 MiB, so keep each file below that.
- The CSP in `web/_headers` only allows this site's own files. Anything loaded
  from another host needs an entry there, and only `wrangler dev` will show it.

## Decided against

- **Matching the reference's ink coverage** (3.45% against ~2.0% for Innsbruck).
  Darker, thicker `minor` and `path` strokes only reach 2.3% there, while Vienna
  goes from 4.8% to 6.1%, past the point where the hierarchy turns to grey. The
  styling is balanced across cities, not tuned to one.
- **"Add a city" in the picker.** It would send every visitor's query, tens of
  MB each, to the volunteer-run Overpass servers. New cities are fetched once
  with the CLI and committed.

## Conventions

- Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, …).
- ES modules throughout (`"type": "module"`).
- No test suite yet; verification is visual — render, rasterize a preview, and
  compare against the reference.
