# city-poster

Print-ready city map posters generated from OpenStreetMap data, in a minimal
monochrome style.

**[Make one in your browser → city-poster.ondrejsevcik.com](https://city-poster.ondrejsevcik.com)**

![The picker with a poster of Prague, and controls for city, style, size, layers and download](docs/screenshot.png)

Renders vector SVG at physical dimensions, so the same source produces a crisp
30×40 cm print or a 70×100 cm one with identical visual weight. Exports PNG at
print resolution and a PDF sized to the exact trim.

## Setup

Requires Node.js 22 or newer.

```bash
git clone https://github.com/ondrejsevcik/city-poster.git
cd city-poster
npm install
```

Nine cities are bundled and work offline straight away: **Brno**,
**Copenhagen**, **Innsbruck**, **New York**, **Ostrava**, **Prague**,
**Sydney**, **Tallinn** and **Vienna**. New York and Sydney come without
building footprints, to keep their files small.

## Interactive picker

```bash
npm start        # http://localhost:5173
```

Choose a city, drag the map to frame it, zoom with `+` / `−`, toggle layers,
set the title, then download a PDF, PNG or SVG. The picker also shows the
equivalent CLI command, so a framing can be reproduced exactly.

Everything runs in the browser, print-resolution export included. There is no
backend.

## Command line

```bash
# Render a bundled city
node src/cli.js -c "Innsbruck, Austria" --center 47.2683,11.3913 --span 0.055

# Print-ready PDF at 300 DPI
node src/cli.js -c "Prague, Czechia" --center 50.0875,14.4213 --span 0.04 --pdf

# Dark version for screen
node src/cli.js -c "Tallinn, Estonia" --style midnight --dpi 96
```

Run `node src/cli.js --help` for all options.

### Adding a city

Any other city is downloaded once from OpenStreetMap and then renders offline:

```bash
node src/cli.js fetch "Salzburg, Austria" --center 47.8009,13.0448 --span 0.08
node src/cli.js list
```

`--span` is the downloaded area's height in degrees of latitude. Fetch a little
more than you plan to show, so there is room to pan. For very large cities,
add `--no-buildings` to keep the download manageable.

Downloads come from the public [Overpass API](https://wiki.openstreetmap.org/wiki/Overpass_API),
which is volunteer-run. The client rotates between mirrors and retries, but
mirrors are sometimes down or overloaded. If a fetch fails, try again later. If
every mirror fails to connect at once, check whether a VPN, proxy or firewall is
blocking them.

For a city with hills, add terrain contours. They are computed from elevation
data (about 40 MB per tile, downloaded once) and drawn with `--contours`:

```bash
node src/cli.js contours "Salzburg, Austria"
node src/cli.js -c "Salzburg, Austria" --span 0.055 --contours
```

Innsbruck comes with them.

Downloaded cities are saved to `data/` and are not committed (see `.gitignore`).

## Key options

| Flag | Purpose |
|---|---|
| `--city, -c` | Any place name Nominatim resolves |
| `--center <lat,lon>` | Centre of the crop. Nominatim centres on the *administrative* area, which for mountain cities includes a lot of terrain |
| `--span <degrees>` | Crop height in degrees of latitude. `0.03` tight centre, `0.06` city, `0.12` metro |
| `--size, -s` | `50x70` (default), `30x40`, `70x100`, `a2`, `a1`, … |
| `--dpi` | `300` for print (default), `96` for screen |
| `--style` | `nordic` (default), `midnight`, `blueprint`, `sepia` |
| `--buildings` | Building footprints. Richer texture, slower |
| `--paths` | Footpaths and tracks |
| `--contours` | Terrain contours, if the city has them |
| `--pdf` | Print-ready PDF at exact trim size |
| `--fade <0..1>` | How much the map dissolves into the background above the title |
| `--no-frame` | Drop the double border rule |

## Sizes

`50x70` is the standard European/Scandinavian poster size (50 × 70 cm). It is
*not* part of the ISO A-series — A2 is 42 × 59.4 cm and A1 is 59.4 × 84.1 cm —
but its 1:1.4 ratio is close enough to A-series' 1:1.414 that the two look
nearly identical, and frames for it are easy to find.

At 300 DPI, 50×70 is **5906 × 8268 px** (48.8 MP).

## Output

Each run writes to `--out` (default `output/`):

- `<city>-<style>-<size>.svg` — vector source, infinitely scalable
- `<city>-<style>-<size>-<dpi>dpi.png` — raster at print resolution
- `<city>-<style>-<size>.pdf` — with `--pdf`, page sized to exact trim

Give the print shop the **PDF** or the **300 DPI PNG**. The PDF carries the
physical page size, so there is no ambiguity about scale.

## How it works

```
place name → Nominatim geocode → bbox
           → Overpass API, or local data/ (OSM ways/relations)
           → GeoJSON features grouped by layer
           → d3-geo Mercator projection fitted to the bbox
           → SVG (mm units, styled per layer)
           → sharp rasterizes to PNG / embedded PDF
```

### Design notes

**Stroke widths are in millimetres, not pixels.** This is what makes the design
resolution-independent — a 0.3 mm hairline is 0.3 mm whether you export at 150
or 600 DPI. Pixel widths would make roads look half as thick every time you
doubled the resolution.

**Layers merge into one `<path>` each.** A city can carry 100k+ building
polygons; as separate elements that is a DOM renderers choke on. Concatenated
into a single `d` string per layer, render time drops from minutes to seconds.

**Ring winding is normalised before projection.** d3-geo treats GeoJSON polygons
as *spherical*, so winding direction decides which side is the interior. OSM
makes no winding guarantee, and a ring wound the wrong way is read as "the
entire globe except this pond" — it projects to coordinates in the millions and
floods the poster with solid grey. `toClockwise()` in `src/geometry.js` fixes
this, and the same trap applies to the bbox polygon in `buildProjection()`.

**Oversized areas are dropped.** A single `landuse=forest` relation around an
alpine city can be larger than the map. Areas spanning more than 1.5× the bbox
contribute nothing but a flat wash, so they are filtered out. Water is kept:
a river's polygon runs far past the map, and it still belongs on the poster.

**The sea is built from coastlines.** OSM has no polygon for the sea, only
coastline ways with water on their right. `src/coastline.js` joins them, cuts
them at the edge of the downloaded area and closes them on the water side.

**City data is compacted and gzipped.** Coordinates are rounded to ~11 cm and
tags the renderer never reads are dropped, then the file is gzipped. Prague goes
from about 150 MB of raw Overpass output to under 10 MB.

## Deploying

The picker is a static site on Cloudflare Workers. `npm run build` writes it to
`dist/`, and `wrangler.jsonc` points Cloudflare there. There is no Worker
script: visitors only download files, and their own browser renders the posters.
Every city in `data/` at build time is included.

One-time setup in the Cloudflare dashboard:

1. Open **Workers & Pages → Create → Import a repository** and pick this repo.
2. Keep the project name `city-poster` and set the production branch to `main`.
3. Build command `npm run build`, deploy command `npx wrangler deploy`.

Every push to `main` then deploys. The first deploy creates the subdomain and
its certificate. To run the built site locally with the production headers, use
`npx wrangler dev`.

## Notes

- City files downloaded before the sea was supported have no coastline. Run
  `fetch` again to add it.
- The typographic block is rasterized into PNG/PDF output. If a print shop wants
  live text, hand them the SVG.

## License

Code: [MIT](LICENSE).

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors,
available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/).
The bundled city files in `data/` are under the ODbL too (see
[data/LICENSE.md](data/LICENSE.md)). Every poster carries the
"© OpenStreetMap contributors" credit by default. Keep it if you publish or sell
prints.

Terrain contours are produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014
and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the
European Union and ESA; all rights reserved. Posters that show them carry this
credit too.
