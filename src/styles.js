/**
 * Visual styles.
 *
 * A style is a lookup from layer name to stroke/fill properties, plus draw
 * order. Widths are expressed in millimetres of final printed output, NOT in
 * pixels — the renderer converts mm to user units. This is what makes a poster
 * look identical at 30x40cm and 70x100cm: a 0.3mm hairline is a 0.3mm hairline
 * regardless of the raster resolution you export at.
 *
 * `order` is the painter's-algorithm sequence: lower numbers are drawn first
 * and therefore sit underneath. Getting this right is most of the visual craft
 * — water under green under roads, thin roads under thick roads.
 */

/** Layers drawn as filled areas rather than strokes, when the way is closed. */
export const AREA_LAYERS = new Set(['water', 'green', 'building']);

const NORDIC = {
  name: 'nordic',
  description: 'Monochrome light — matches the classic Scandinavian map poster.',
  background: '#ffffff',
  ink: '#0f0f0f',
  layers: {
    // Green is deliberately near-invisible. In a mountain city the forest
    // polygons cover most of the frame, so anything darker than this reads as
    // a muddy grey wash and destroys the contrast the linework depends on.
    // Ink coverage is tuned to ~3.5-4% of the map area, measured against the
    // reference poster. Below ~2% the poster reads as washed out at viewing
    // distance; above ~6% the hierarchy muddies into grey.
    green:     { order: 10, fill: '#f7f7f7', stroke: null },
    contour:   { order: 15, stroke: '#a3a3a3', width: 0.16 },
    water:     { order: 20, fill: '#d4d4d4', stroke: null },
    waterway:  { order: 21, stroke: '#c4c4c4', width: 0.40 },
    building:  { order: 30, fill: '#e0e0e0', stroke: null },
    path:      { order: 40, stroke: '#b8b8b8', width: 0.11 },
    // The gap between `minor` and `secondary` carries the whole composition:
    // minor streets are texture, the tiers above them are structure. Compress
    // that gap and the poster reads as undifferentiated grey mesh at distance.
    minor:     { order: 50, stroke: '#6e6e6e', width: 0.17 },
    rail:      { order: 55, stroke: '#7a7a7a', width: 0.24 },
    secondary: { order: 60, stroke: '#1c1c1c', width: 0.38 },
    primary:   { order: 70, stroke: '#000000', width: 0.58 },
    motorway:  { order: 80, stroke: '#000000', width: 0.88 },
  },
};

const MIDNIGHT = {
  name: 'midnight',
  description: 'Inverted — pale lines on near-black. High impact framed.',
  background: '#12141a',
  ink: '#f4f4f4',
  layers: {
    green:     { order: 10, fill: '#191c24', stroke: null },
    contour:   { order: 15, stroke: '#454c5e', width: 0.15 },
    water:     { order: 20, fill: '#0a1628', stroke: null },
    waterway:  { order: 21, stroke: '#14304f', width: 0.35 },
    building:  { order: 30, fill: '#1c1f28', stroke: null },
    path:      { order: 40, stroke: '#31353f', width: 0.10 },
    minor:     { order: 50, stroke: '#5a606e', width: 0.16 },
    rail:      { order: 55, stroke: '#4a4f5c', width: 0.22 },
    secondary: { order: 60, stroke: '#9aa2b4', width: 0.30 },
    primary:   { order: 70, stroke: '#d2d8e4', width: 0.45 },
    motorway:  { order: 80, stroke: '#ffffff', width: 0.70 },
  },
};

const BLUEPRINT = {
  name: 'blueprint',
  description: 'Cyan linework on deep navy, technical-drawing feel.',
  background: '#0d2137',
  ink: '#e8f4ff',
  layers: {
    green:     { order: 10, fill: '#122b45', stroke: null },
    contour:   { order: 15, stroke: '#2f6390', width: 0.15 },
    water:     { order: 20, fill: '#0a1a2c', stroke: null },
    waterway:  { order: 21, stroke: '#2a6a9a', width: 0.35 },
    building:  { order: 30, fill: '#143050', stroke: null },
    path:      { order: 40, stroke: '#2c5578', width: 0.10 },
    minor:     { order: 50, stroke: '#4d87b5', width: 0.16 },
    rail:      { order: 55, stroke: '#3f7099', width: 0.22 },
    secondary: { order: 60, stroke: '#7fc0e8', width: 0.30 },
    primary:   { order: 70, stroke: '#b8e2ff', width: 0.45 },
    motorway:  { order: 80, stroke: '#ffffff', width: 0.70 },
  },
};

const SEPIA = {
  name: 'sepia',
  description: 'Warm ink on aged paper — vintage cartography.',
  background: '#f4ecdd',
  ink: '#3b2f24',
  layers: {
    green:     { order: 10, fill: '#e6ddc7', stroke: null },
    contour:   { order: 15, stroke: '#b8a684', width: 0.15 },
    water:     { order: 20, fill: '#dcd4c0', stroke: null },
    waterway:  { order: 21, stroke: '#c4b89c', width: 0.35 },
    building:  { order: 30, fill: '#e8dfc9', stroke: null },
    path:      { order: 40, stroke: '#c9bda4', width: 0.10 },
    minor:     { order: 50, stroke: '#9b8a70', width: 0.16 },
    rail:      { order: 55, stroke: '#a0917a', width: 0.22 },
    secondary: { order: 60, stroke: '#6b5a45', width: 0.30 },
    primary:   { order: 70, stroke: '#4a3c2e', width: 0.45 },
    motorway:  { order: 80, stroke: '#3b2f24', width: 0.70 },
  },
};

export const STYLES = {
  nordic: NORDIC,
  midnight: MIDNIGHT,
  blueprint: BLUEPRINT,
  sepia: SEPIA,
};

export function getStyle(name) {
  const style = STYLES[name];
  if (!style) {
    throw new Error(
      `Unknown style "${name}". Available: ${Object.keys(STYLES).join(', ')}`
    );
  }
  return style;
}

/** Layers sorted into draw order for a given style. */
export function drawOrder(style, activeLayers) {
  return activeLayers
    .filter((l) => style.layers[l])
    .sort((a, b) => style.layers[a].order - style.layers[b].order);
}
