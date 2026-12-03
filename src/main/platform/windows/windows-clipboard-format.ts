/** Pad an offset to the fixed 10-digit width CF_HTML headers conventionally use. */
const pad = (value: number): string => String(value).padStart(10, '0');

const FRAGMENT_START = '<!--StartFragment-->';
const FRAGMENT_END = '<!--EndFragment-->';

/**
 * Wrap `markup` in a CF_HTML payload: UTF-8 whose header holds BYTE offsets into itself.
 * Fixed-width offsets keep the header length constant, so one pass computes them. Pure.
 */
export const buildCfHtml = (markup: string): string => {
  const header = (startHtml: number, endHtml: number, startFrag: number, endFrag: number): string =>
    `Version:0.9\r\nStartHTML:${pad(startHtml)}\r\nEndHTML:${pad(endHtml)}\r\n` +
    `StartFragment:${pad(startFrag)}\r\nEndFragment:${pad(endFrag)}\r\n`;
  const pre = `<html><body>\r\n${FRAGMENT_START}`;
  const post = `${FRAGMENT_END}\r\n</body></html>`;
  // The header's byte length is constant regardless of the (always 10-digit) values.
  const headerLength = Buffer.byteLength(header(0, 0, 0, 0));
  const startHtml = headerLength;
  const startFragment = headerLength + Buffer.byteLength(pre);
  const endFragment = startFragment + Buffer.byteLength(markup);
  const endHtml = endFragment + Buffer.byteLength(post);
  return `${header(startHtml, endHtml, startFragment, endFragment)}${pre}${markup}${post}`;
};

/** The fragment between the StartFragment/EndFragment markers, else from the first tag. Pure. */
export const extractCfHtmlFragment = (cfHtml: string): string => {
  const start = cfHtml.indexOf(FRAGMENT_START);
  const end = cfHtml.indexOf(FRAGMENT_END);
  if (start !== -1 && end !== -1) {
    return cfHtml.slice(start + FRAGMENT_START.length, end);
  }
  const firstTag = cfHtml.indexOf('<');
  return firstTag === -1 ? '' : cfHtml.slice(firstTag);
};

const BITMAPINFOHEADER_SIZE = 40;
const BI_RGB = 0;
/** `biCompression`: 3 trailing color-mask DWORDs after a v3 header. */
const BI_BITFIELDS = 3;
/** `biCompression`: 4 trailing color-mask DWORDs after a v3 header. */
const BI_ALPHABITFIELDS = 6;

/**
 * Byte offset of the pixel array within a packed DIB (the `CF_DIB` clipboard
 * payload: header, then optional color masks/palette, then pixels). Mirrors the
 * Win32 rule: a v3 `BITMAPINFOHEADER` carries `BI_BITFIELDS`/`BI_ALPHABITFIELDS`
 * masks AFTER it (v4/v5 headers embed them), and palettised depths (≤8bpp) carry
 * a color table of `biClrUsed` entries (or `2^bitCount` when zero). Pure.
 */
export const dibBitsOffset = (header: Uint8Array): number => {
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const biSize = view.getUint32(0, true);
  const biBitCount = view.getUint16(14, true);
  const biCompression = view.getUint32(16, true);
  const biClrUsed = view.getUint32(32, true);
  let masks = 0;
  if (biSize === BITMAPINFOHEADER_SIZE) {
    if (biCompression === BI_BITFIELDS) {
      masks = 12;
    } else if (biCompression === BI_ALPHABITFIELDS) {
      masks = 16;
    }
  }
  const paletteEntries =
    biBitCount <= 8 ? (biClrUsed !== 0 ? biClrUsed : 1 << biBitCount) : biClrUsed;
  return biSize + masks + paletteEntries * 4;
};

/**
 * Whether a `CF_DIB` (written by any process) holds every pixel its header claims, so
 * GDI+ never reads past the copied buffer. Uncompressed rows are DWORD-aligned;
 * compressed pixels must fit `biSizeImage`. Pure.
 */
export const dibIsComplete = (dib: Uint8Array): boolean => {
  if (dib.length < BITMAPINFOHEADER_SIZE) {
    return false;
  }
  const view = new DataView(dib.buffer, dib.byteOffset, dib.byteLength);
  const biSize = view.getUint32(0, true);
  const width = view.getInt32(4, true);
  const height = view.getInt32(8, true);
  const biCompression = view.getUint32(16, true);
  if (biSize < BITMAPINFOHEADER_SIZE || biSize > dib.length || width <= 0 || height === 0) {
    return false;
  }
  const uncompressed =
    biCompression === BI_RGB ||
    biCompression === BI_BITFIELDS ||
    biCompression === BI_ALPHABITFIELDS;
  const stride = Math.floor((width * view.getUint16(14, true) + 31) / 32) * 4;
  const pixelBytes = uncompressed ? stride * Math.abs(height) : view.getUint32(20, true);
  return pixelBytes > 0 && dibBitsOffset(dib) + pixelBytes <= dib.length;
};

/**
 * Build a packed 32bpp `BI_RGB` DIB (the `CF_DIB` clipboard format) from
 * top-down BGRA scanlines. DIBs are stored bottom-up, so rows are flipped; the
 * source stride may exceed the row width (GDI+ pads scanlines). Pure.
 */
export const buildPackedDib = (
  width: number,
  height: number,
  bgraTopDown: Uint8Array,
  srcStride: number,
): Uint8Array => {
  const rowBytes = width * 4; // 32bpp scanlines are inherently DWORD-aligned
  const dib = new Uint8Array(BITMAPINFOHEADER_SIZE + rowBytes * height);
  const view = new DataView(dib.buffer);
  view.setUint32(0, BITMAPINFOHEADER_SIZE, true); // biSize
  view.setInt32(4, width, true); // biWidth
  view.setInt32(8, height, true); // biHeight > 0 -> bottom-up
  view.setUint16(12, 1, true); // biPlanes
  view.setUint16(14, 32, true); // biBitCount
  view.setUint32(16, 0, true); // biCompression = BI_RGB
  view.setUint32(20, rowBytes * height, true); // biSizeImage
  for (let y = 0; y < height; y += 1) {
    const src = y * srcStride;
    const dst = BITMAPINFOHEADER_SIZE + (height - 1 - y) * rowBytes;
    dib.set(bgraTopDown.subarray(src, src + rowBytes), dst);
  }
  return dib;
};
