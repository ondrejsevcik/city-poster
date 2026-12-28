/**
 * SVG composition: assemble projected geometry + typography into a poster.
 *
 * The whole document is laid out in millimetres. The SVG `viewBox` is set to
 * the poster's physical size in mm, and `width`/`height` attributes carry
 * explicit mm units. Any renderer then scales it to whatever pixel density we
 * ask for, and all the stroke widths from styles.js are literally correct.
 */

import { buildProjection, buildPathGenerator, roundPath } from './geometry.js';
import { drawOrder, AREA_LAYERS } from './styles.js';

/** Below this crop height, in degrees of latitude, every contour is drawn. */
const FINE_CONTOUR_SPAN = 0.06;

/** Required on posters that show contours, by the elevation data's licence. */
const TERRAIN_CREDIT =
  'Terrain produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and ' +
  '© Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the ' +
  'European Union and ESA; all rights reserved';

/** Standard poster sizes, in millimetres [width, height]. */
export const PAPER_SIZES = {
  // Scandinavian / European retail sizes (the 50x70 family, ratio ~1:1.4)
  '30x40': [300, 400],
  '40x50': [400, 500],
  '50x70': [500, 700],
  '61x91': [610, 910],
  '70x100': [700, 1000],
  // ISO A-series (ratio 1:1.414)
  a4: [210, 297],
  a3: [297, 420],
  a2: [420, 594],
  a1: [594, 841],
  a0: [841, 1189],
  // US
  letter: [216, 279],
  tabloid: [279, 432],
};

export function getPaperSize(name) {
  const key = String(name).toLowerCase().replace(/\s|cm/g, '').replace(/×/g, 'x');
  const size = PAPER_SIZES[key];
  if (!size) {
    throw new Error(
      `Unknown size "${name}". Available: ${Object.keys(PAPER_SIZES).join(', ')}`
    );
  }
  return size;
}

/** Format a decimal degree as e.g. "47.268°N". */
export function formatCoord(value, positive, negative) {
  const hemisphere = value >= 0 ? positive : negative;
  return `${Math.abs(value).toFixed(3)}°${hemisphere}`;
}

/**
 * Estimated width of upper-case bold text in em, tracking excluded. Uses
 * Helvetica Bold's metrics; there is no text measurement outside a browser.
 */
function titleEm(text) {
  let em = 0;
  for (const ch of text) {
    if (/[ I.,'’|]/.test(ch)) em += 0.28;
    else if (/[MWÆŒ]/.test(ch)) em += 0.94;
    else if (/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch)) em += 1;
    else em += 0.75;
  }
  return em;
}

/** Escape text for safe inclusion in XML content. */
function esc(str) {
  return String(str)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')   // not allowed in XML at all
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Letter-spacing is what makes this poster style read as "designed" rather
 * than "typed". SVG supports it natively via the letter-spacing attribute,
 * but it adds trailing space after the final glyph, which breaks centering.
 * We compensate by shifting left by half a space.
 */
function trackedText({ text, x, y, size, tracking, weight, fill, family, anchor = 'middle' }) {
  const dx = anchor === 'middle' ? -tracking / 2 : 0;
  return (
    `<text x="${(x + dx).toFixed(2)}" y="${y.toFixed(2)}" ` +
    `font-family="${esc(family)}" font-size="${size}" font-weight="${weight}" ` +
    `letter-spacing="${tracking}" fill="${fill}" text-anchor="${anchor}">` +
    `${esc(text)}</text>`
  );
}

/**
 * Compose the full poster SVG.
 *
 * Layout model, top to bottom:
 *   [ margin ]
 *   [ optional thin frame rule ]
 *   [ map viewport                       ]
 *   [ title block: city / country / coords ]
 *   [ margin ]
 */
export function renderPoster({
  featureGroups,
  bbox,
  style,
  size,            // [widthMm, heightMm]
  title,
  subtitle,
  coordsLabel,
  layers,
  margin = 0.06,   // fraction of poster width
  frame = true,
  fade = 0.18,     // fraction of map height that fades out at the bottom
  fontFamily = 'Helvetica Neue, Helvetica, Arial, sans-serif',
  // Required by the ODbL licence of the OpenStreetMap data. Small enough to
  // stay out of the way, but present on every exported poster.
  attribution = '© OpenStreetMap contributors',
}) {
  const [W, H] = size;

  // --- Layout arithmetic -------------------------------------------------
  const m = W * margin;

  // The title block's height scales with poster width so typography stays in
  // proportion across sizes. Derived from the reference poster's proportions.
  const titleSize = W * 0.098;
  const subtitleSize = W * 0.036;
  const coordsSize = W * 0.026;

  const hasSubtitle = Boolean(subtitle);
  const hasCoords = Boolean(coordsLabel);

  // Vertical space reserved beneath the map for text.
  const titleBlockH =
    titleSize * 1.05 +
    (hasSubtitle ? subtitleSize * 2.5 : 0) +
    (hasCoords ? coordsSize * 2.4 : 0);

  const mapX = m;
  const mapY = m;
  const mapW = W - m * 2;
  const mapH = H - m * 2 - titleBlockH;

  // --- Projection --------------------------------------------------------
  const projection = buildProjection(bbox, mapW, mapH);
  const path = buildPathGenerator(projection);

  // --- What this crop shows ----------------------------------------------
  const [south, west, north, east] = bbox;
  const latSpan = north - south;
  const lonSpan = east - west;
  // Half a stroke of a line just outside can still reach into the map.
  const reach = 0.02;

  const isVisible = (layerName, { bounds: [s, w, n, e], properties }) => {
    if (n < south - latSpan * reach || s > north + latSpan * reach ||
        e < west - lonSpan * reach || w > east + lonSpan * reach) return false;

    // An area much larger than the map adds nothing but a flat wash, typically
    // an alpine forest. Water is exempt: a river's polygon runs far past the
    // map, and dropping it would erase the Danube from Vienna.
    if (AREA_LAYERS.has(layerName) && layerName !== 'water' &&
        (n - s) + (e - w) > (latSpan + lonSpan) * 1.5) return false;

    return !(properties.minorContour && latSpan > FINE_CONTOUR_SPAN);
  };

  // --- Map layers --------------------------------------------------------
  let credit = attribution;
  const ordered = drawOrder(style, layers);
  const layerSvg = [];

  for (const layerName of ordered) {
    const features = featureGroups.get(layerName);
    if (!features || !features.length) continue;

    const spec = style.layers[layerName];
    const isArea = AREA_LAYERS.has(layerName);

    // Merging every feature in a layer into ONE path element is the single
    // biggest performance lever here. A city can have 100k buildings; as
    // separate <path> elements that is a 100k-node DOM that renderers choke
    // on. Concatenated into one `d` string it stays fast and the file is far
    // smaller, since we only pay for the styling attributes once.
    const dParts = [];
    for (const f of features) {
      if (!isVisible(layerName, f)) continue;
      const d = path(f);
      if (d) dParts.push(d);
    }
    if (!dParts.length) continue;

    if (layerName === 'contour' && credit) credit += ` · ${TERRAIN_CREDIT}`;
    const d = roundPath(dParts.join(''));

    const attrs = isArea && spec.fill
      ? `fill="${spec.fill}" stroke="none"`
      : `fill="none" stroke="${spec.stroke}" stroke-width="${spec.width}" ` +
        `stroke-linecap="round" stroke-linejoin="round"`;

    layerSvg.push(`<path class="${layerName}" ${attrs} d="${d}"/>`);
  }

  // --- Typography --------------------------------------------------------
  const textParts = [];
  let cursorY = mapY + mapH;

  // Long names shrink to the map's width. Only the type shrinks, not the space
  // reserved for it, so the map's crop stays the same for every title.
  const titleText = title.toUpperCase();
  const titleFit = Math.min(1,
    mapW / (titleSize * (titleEm(titleText) + [...titleText].length * 0.08)));
  const titleFont = titleSize * titleFit;

  cursorY += titleSize * 0.92;
  textParts.push(
    trackedText({
      text: titleText,
      x: W / 2,
      y: cursorY,
      size: titleFont,
      tracking: titleFont * 0.08,
      weight: 700,
      fill: style.ink,
      family: fontFamily,
    })
  );

  if (hasSubtitle) {
    cursorY += subtitleSize * 1.75;

    // The reference has short rules flanking the country name. Their length is
    // derived from the estimated text width so they never collide with it.
    // Next to a long name they get shorter, then disappear.
    const fullTextW = subtitle.length * subtitleSize * 0.95;
    const subtitleFit = Math.min(1, mapW / fullTextW);
    const approxTextW = fullTextW * subtitleFit;
    const subtitleFont = subtitleSize * subtitleFit;
    const gap = subtitleSize * 1.1;
    const ruleLen = Math.min(W * 0.14, W / 2 - approxTextW / 2 - gap - m);
    const ruleY = cursorY - subtitleSize * 0.3;
    const innerL = W / 2 - approxTextW / 2 - gap;
    const innerR = W / 2 + approxTextW / 2 + gap;

    if (ruleLen > W * 0.02) textParts.push(
      `<line x1="${(innerL - ruleLen).toFixed(2)}" y1="${ruleY.toFixed(2)}" ` +
        `x2="${innerL.toFixed(2)}" y2="${ruleY.toFixed(2)}" ` +
        `stroke="${style.ink}" stroke-width="${(W * 0.0035).toFixed(3)}"/>`,
      `<line x1="${innerR.toFixed(2)}" y1="${ruleY.toFixed(2)}" ` +
        `x2="${(innerR + ruleLen).toFixed(2)}" y2="${ruleY.toFixed(2)}" ` +
        `stroke="${style.ink}" stroke-width="${(W * 0.0035).toFixed(3)}"/>`
    );
    textParts.push(
      trackedText({
        text: subtitle.toUpperCase(),
        x: W / 2,
        y: cursorY,
        size: subtitleFont,
        tracking: subtitleFont * 0.38,
        weight: 400,
        fill: style.ink,
        family: fontFamily,
      })
    );
  }

  if (hasCoords) {
    cursorY += coordsSize * 1.9;
    textParts.push(
      trackedText({
        text: coordsLabel,
        x: W / 2,
        y: cursorY,
        size: coordsSize,
        tracking: coordsSize * 0.06,
        weight: 300,
        fill: style.ink,
        family: fontFamily,
      })
    );
  }

  // --- Attribution -------------------------------------------------------
  // Bottom-right, in the band between the title block and the frame. Muted so
  // it reads as a credit line, not part of the design.
  if (credit) {
    const attrSize = W * 0.006;
    textParts.push(
      `<text x="${(W - m).toFixed(2)}" y="${(H - m * 0.72).toFixed(2)}" ` +
      `font-family="${esc(fontFamily)}" font-size="${attrSize.toFixed(3)}" font-weight="300" ` +
      `fill="${style.ink}" fill-opacity="0.55" text-anchor="end">${esc(credit)}</text>`
    );
  }

  // --- Frame -------------------------------------------------------------
  // Double rule, as in the reference: a heavier outer border with a hairline
  // inset just inside it. The gap between them is what makes it read as a
  // deliberate frame rather than a thick line — too tight and they merge at
  // viewing distance, too wide and they look like two unrelated borders.
  const outerInset = m * 0.42;
  const frameGap = W * 0.012;
  const outerW = W * 0.0055;
  const innerW = W * 0.0016;

  const frameSvg = frame
    ? [
        `<rect x="${outerInset.toFixed(2)}" y="${outerInset.toFixed(2)}" ` +
          `width="${(W - outerInset * 2).toFixed(2)}" height="${(H - outerInset * 2).toFixed(2)}" ` +
          `fill="none" stroke="${style.ink}" stroke-width="${outerW.toFixed(3)}"/>`,
        `<rect x="${(outerInset + frameGap).toFixed(2)}" y="${(outerInset + frameGap).toFixed(2)}" ` +
          `width="${(W - (outerInset + frameGap) * 2).toFixed(2)}" ` +
          `height="${(H - (outerInset + frameGap) * 2).toFixed(2)}" ` +
          `fill="none" stroke="${style.ink}" stroke-width="${innerW.toFixed(3)}"/>`,
      ].join('\n  ')
    : '';

  // --- Assemble ----------------------------------------------------------
  // The map group is clipped to its viewport so ways extending beyond the bbox
  // (which Overpass always returns) get cut cleanly at the map edge.
  // --- Fade mask ---------------------------------------------------------
  // In the reference the map dissolves into the paper above the title instead
  // of stopping at a hard edge. A luminance mask does this cleanly: white
  // areas of the mask keep the map fully opaque, black areas hide it, and the
  // gradient between them produces the fade.
  //
  // The stops are placed as fractions of the map height. The fade only occupies
  // the bottom ~18% so the city core stays at full strength; starting it higher
  // washes out real detail.
  const fadeStart = fade ? Math.max(0, 1 - fade) : 1;

  const maskDef = fade
    ? `
    <linearGradient id="fadegrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff"/>
      <stop offset="${fadeStart.toFixed(3)}" stop-color="#fff"/>
      <stop offset="1" stop-color="#000"/>
    </linearGradient>
    <mask id="fademask">
      <rect x="0" y="0" width="${mapW}" height="${mapH}" fill="url(#fadegrad)"/>
    </mask>`
    : '';

  const mapAttrs = [
    `transform="translate(${mapX.toFixed(3)},${mapY.toFixed(3)})"`,
    'clip-path="url(#mapclip)"',
    fade ? 'mask="url(#fademask)"' : '',
  ].filter(Boolean).join(' ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     width="${W}mm" height="${H}mm"
     viewBox="0 0 ${W} ${H}">
  <defs>
    <clipPath id="mapclip">
      <rect x="0" y="0" width="${mapW}" height="${mapH}"/>
    </clipPath>${maskDef}
  </defs>
  <rect width="${W}" height="${H}" fill="${style.background}"/>
  <g ${mapAttrs}>
${layerSvg.map((s) => '    ' + s).join('\n')}
  </g>
${textParts.map((s) => '  ' + s).join('\n')}
  ${frameSvg}
</svg>
`;
}
