/**
 * Minimal PDF writer.
 *
 * We embed the already-rendered high-resolution PNG into a PDF page sized in
 * real-world millimetres. This is what print shops actually want: a page whose
 * trim size is unambiguous, with image data at or above 300 DPI.
 *
 * Writing the PDF by hand rather than pulling in a PDF library keeps the
 * dependency list short, and the format we need here is genuinely small — one
 * page, one image, no fonts (the type is already rasterised into the image).
 *
 * PDF units are "points" at 72 per inch, so: mm / 25.4 * 72.
 */

import { deflateSync } from 'node:zlib';

const MM_TO_PT = 72 / 25.4;

/**
 * Build a single-page PDF embedding a PNG's raw pixel data.
 *
 * We pass `rgb` (already-decoded, alpha removed) rather than the PNG file
 * itself. PDF can host DCTDecode (JPEG) natively, but PNG's filtering scheme
 * has no direct PDF equivalent, so re-compressing raw samples with Flate is
 * both simpler and lossless.
 */
export function buildImagePdf({ rgb, width, height, pageWidthMm, pageHeightMm }) {
  const pageW = (pageWidthMm * MM_TO_PT).toFixed(4);
  const pageH = (pageHeightMm * MM_TO_PT).toFixed(4);

  const compressed = deflateSync(rgb, { level: 9 });

  const objects = [];
  const enc = (s) => Buffer.from(s, 'latin1');

  objects[1] = enc('<< /Type /Catalog /Pages 2 0 R >>');
  objects[2] = enc('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  objects[3] = enc(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
    `/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`
  );

  // Content stream: scale the unit-square image up to fill the whole page.
  const content = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;
  objects[4] = Buffer.concat([
    enc(`<< /Length ${content.length} >>\nstream\n`),
    enc(content),
    enc('endstream'),
  ]);

  objects[5] = Buffer.concat([
    enc(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode ` +
      `/Length ${compressed.length} >>\nstream\n`
    ),
    compressed,
    enc('\nendstream'),
  ]);

  // --- Serialise with a cross-reference table ----------------------------
  const chunks = [enc('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  let offset = chunks[0].length;
  const offsets = [];

  for (let i = 1; i < objects.length; i++) {
    offsets[i] = offset;
    const head = enc(`${i} 0 obj\n`);
    const tail = enc('\nendobj\n');
    const body = objects[i];
    chunks.push(head, body, tail);
    offset += head.length + body.length + tail.length;
  }

  const xrefStart = offset;
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  xref += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(enc(xref));

  return Buffer.concat(chunks);
}
