/**
 * Print-resolution export, entirely in the browser.
 *
 * A 50x70 poster at 300 DPI is 49 megapixels and an A0 is 139, more than a
 * canvas may hold in some browsers (iOS Safari stops at 16.7 MP). So we never
 * make a full-size canvas: the SVG is drawn in horizontal strips, and each
 * strip's pixels go straight into a streaming deflate. Memory stays at about
 * one strip plus the compressed output.
 */

import { buildImagePdf } from '../src/pdf.js';

/** Pixels per strip. Under every browser's canvas limit, iOS included. */
const STRIP_PIXELS = 12_000_000;

/**
 * Render a poster SVG to a PNG or PDF Blob.
 *
 * `size` is [widthMm, heightMm]; `background` fills any transparency.
 */
export async function exportRaster({ svg, size, dpi, format, background, onProgress = () => {} }) {
  const width = Math.round((size[0] / 25.4) * dpi);
  const height = Math.round((size[1] / 25.4) * dpi);

  // PNG wants a filter-type byte (0 = none) ahead of every row; PDF does not.
  const rowPrefix = format === 'png' ? 1 : 0;

  const image = await loadSvg(svg, width, height);
  const deflated = await deflateRows({ image, width, height, background, rowPrefix, onProgress });

  if (format === 'png') {
    return new Blob(buildPng({ deflated, width, height, dpi }), { type: 'image/png' });
  }
  return new Blob(
    buildImagePdf({ deflated, width, height, pageWidthMm: size[0], pageHeightMm: size[1] }),
    { type: 'application/pdf' }
  );
}

/** Load the SVG as an image whose natural size is the target pixel size. */
async function loadSvg(svg, width, height) {
  // Swapping the mm dimensions for pixels makes browsers rasterise the vectors
  // at full resolution instead of scaling up a screen-sized bitmap.
  const sized = svg.replace(
    /width="[\d.]+mm" height="[\d.]+mm"/,
    `width="${width}" height="${height}"`
  );
  const url = URL.createObjectURL(new Blob([sized], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('the browser could not draw this poster'));
      image.src = url;
    });
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Draw strip by strip and return the zlib-compressed RGB rows as chunks. */
async function deflateRows({ image, width, height, background, rowPrefix, onProgress }) {
  const stripHeight = Math.min(height, Math.floor(STRIP_PIXELS / width));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = stripHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('not enough memory, try a lower DPI');

  const stream = new CompressionStream('deflate');
  const collected = collect(stream.readable);
  const writer = stream.writable.getWriter();

  for (let y = 0; y < height; y += stripHeight) {
    const rows = Math.min(stripHeight, height - y);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, rows);
    ctx.drawImage(image, 0, -y, width, height);
    await writer.write(packRgb(ctx.getImageData(0, 0, width, rows).data, width, rows, rowPrefix));

    onProgress((y + rows) / height);
    // Let the page repaint between strips.
    await new Promise((r) => setTimeout(r));
  }

  // Safari holds on to canvas memory until the canvas is collected or shrunk.
  canvas.width = canvas.height = 0;

  await writer.close();
  return collected;
}

async function collect(readable) {
  const chunks = [];
  const reader = readable.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    chunks.push(value);
  }
}

/** RGBA -> RGB, leaving `rowPrefix` zero bytes at the start of each row. */
function packRgb(rgba, width, rows, rowPrefix) {
  const out = new Uint8Array(rows * (width * 3 + rowPrefix));
  let i = 0;
  let o = 0;
  for (let row = 0; row < rows; row++) {
    o += rowPrefix;
    for (let x = 0; x < width; x++) {
      out[o++] = rgba[i++];
      out[o++] = rgba[i++];
      out[o++] = rgba[i++];
      i++;
    }
  }
  return out;
}

// ---------------------------------------------------------------- PNG

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function pngChunk(type, data) {
  const out = new Uint8Array(data.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);

  // The checksum covers the type and the data, not the length.
  let crc = 0xffffffff;
  for (let i = 4; i < data.length + 8; i++) crc = CRC_TABLE[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
  view.setUint32(data.length + 8, ~crc >>> 0);
  return out;
}

function buildPng({ deflated, width, height, dpi }) {
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, 2], 8); // 8 bits per channel, RGB

  // Physical size, so print software opens the file at the right dimensions.
  const physical = new Uint8Array(9);
  const physicalView = new DataView(physical.buffer);
  const pixelsPerMetre = Math.round(dpi / 0.0254);
  physicalView.setUint32(0, pixelsPerMetre);
  physicalView.setUint32(4, pixelsPerMetre);
  physical[8] = 1; // unit: metre

  return [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    pngChunk('IHDR', header),
    pngChunk('pHYs', physical),
    ...deflated.map((chunk) => pngChunk('IDAT', chunk)),
    pngChunk('IEND', new Uint8Array(0)),
  ];
}
