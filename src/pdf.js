/**
 * Minimal PDF writer.
 *
 * We embed the already-rendered high-resolution raster into a PDF page sized in
 * real-world millimetres. This is what print shops actually want: a page whose
 * trim size is unambiguous, with image data at or above 300 DPI.
 *
 * Writing the PDF by hand rather than pulling in a PDF library keeps the
 * dependency list short, and the format we need here is genuinely small — one
 * page, one image, no fonts (the type is already rasterised into the image).
 *
 * Shared by the CLI and the browser picker, so no Node APIs in here: callers
 * compress the pixels themselves (node:zlib or CompressionStream).
 *
 * PDF units are "points" at 72 per inch, so: mm / 25.4 * 72.
 */

const MM_TO_PT = 72 / 25.4;

/** One byte per character. Every string we write is Latin-1. */
const enc = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

const byteLength = (chunks) => chunks.reduce((n, c) => n + c.length, 0);

/**
 * Build a single-page PDF around 8-bit RGB samples, returned as a list of
 * byte chunks (ready for `new Blob(chunks)` or `Buffer.concat(chunks)`).
 *
 * `deflated` is the zlib-compressed raw samples, also as a list of chunks. We
 * take those rather than a PNG file because PNG's per-row filter bytes have no
 * direct PDF equivalent.
 */
export function buildImagePdf({ deflated, width, height, pageWidthMm, pageHeightMm }) {
  const pageW = (pageWidthMm * MM_TO_PT).toFixed(4);
  const pageH = (pageHeightMm * MM_TO_PT).toFixed(4);

  // Content stream: scale the unit-square image up to fill the whole page.
  const content = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;

  // Object n is objects[n - 1]; each is a list of chunks.
  const objects = [
    [enc('<< /Type /Catalog /Pages 2 0 R >>')],
    [enc('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')],
    [enc(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
      `/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`
    )],
    [enc(`<< /Length ${content.length} >>\nstream\n${content}endstream`)],
    [
      enc(
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode ` +
        `/Length ${byteLength(deflated)} >>\nstream\n`
      ),
      ...deflated,
      enc('\nendstream'),
    ],
  ];

  // --- Serialise with a cross-reference table ----------------------------
  const chunks = [enc('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  let offset = chunks[0].length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;

  objects.forEach((body, i) => {
    xref += String(offset).padStart(10, '0') + ' 00000 n \n';
    const object = [enc(`${i + 1} 0 obj\n`), ...body, enc('\nendobj\n')];
    chunks.push(...object);
    offset += byteLength(object);
  });

  chunks.push(enc(
    `${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${offset}\n%%EOF\n`
  ));
  return chunks;
}
