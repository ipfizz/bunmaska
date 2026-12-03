import { type Pointer, toArrayBuffer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { createLogger } from '../../../common/logger';
import type { ClipboardBackend, ClipboardData } from '../services';
import { fromWide, wstr } from './win32';
import { loadKernel32, loadUser32 } from './win32-ffi';
import {
  GDIP_OK,
  IMAGE_LOCK_MODE_READ,
  loadGdiplus,
  PIXEL_FORMAT_32BPP_ARGB,
} from './win32-gdiplus-ffi';
import {
  buildCfHtml,
  buildPackedDib,
  dibBitsOffset,
  dibIsComplete,
  extractCfHtmlFragment,
} from './windows-clipboard-format';
import { ensureGdiplus, windowsNativeImageBackend } from './windows-native-image';

const log = createLogger('windows-clipboard');

const CF_UNICODETEXT = 13;
const CF_TEXT = 1; // legacy ANSI text, checked for availability only
const CF_BITMAP = 2;
const CF_DIB = 8;
const GMEM_MOVEABLE = 0x0002; // SetClipboardData requires movable memory

let htmlFormatId: number | undefined;
const cfHtmlFormat = (): number => {
  if (htmlFormatId === undefined) {
    htmlFormatId = loadUser32().symbols.RegisterClipboardFormatW(wstr('HTML Format'));
  }
  return htmlFormatId;
};

/** Try `open` up to 10 times 5 ms apart: a clipboard manager or rdpclip holds it briefly. */
export const openWithRetry = (
  open: () => boolean,
  sleep: (ms: number) => void = Bun.sleepSync,
): boolean => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (attempt > 0) {
      sleep(5);
    }
    if (open()) {
      return true;
    }
  }
  return false;
};

/**
 * Run `fn` while the clipboard is open, always closing it afterward. A clipboard still
 * held by another process yields `fallback` (like macOS and Linux, never a throw).
 */
const withClipboard = <T>(fallback: T, fn: () => T): T => {
  const user32 = loadUser32().symbols;
  if (!openWithRetry(() => user32.OpenClipboard(0n) !== 0)) {
    log.warn('clipboard is held by another process; skipping');
    return fallback;
  }
  try {
    return fn();
  } finally {
    user32.CloseClipboard();
  }
};

/** Copy `bytes` into a movable global block and hand it to the clipboard under `format`. */
const setClipboardBytes = (format: number, bytes: Uint8Array): void => {
  const kernel32 = loadKernel32().symbols;
  const user32 = loadUser32().symbols;
  const handle = kernel32.GlobalAlloc(GMEM_MOVEABLE, BigInt(bytes.length));
  if (handle === 0n) {
    throw new FFIError('clipboard: GlobalAlloc failed');
  }
  const dest = kernel32.GlobalLock(handle);
  if (dest === null) {
    kernel32.GlobalFree(handle);
    throw new FFIError('clipboard: GlobalLock failed');
  }
  new Uint8Array(toArrayBuffer(dest, 0, bytes.length)).set(bytes);
  kernel32.GlobalUnlock(handle);
  if (user32.SetClipboardData(format, handle) === 0n) {
    // Ownership did NOT transfer to the clipboard, so we must free the block.
    kernel32.GlobalFree(handle);
    throw new FFIError('clipboard: SetClipboardData failed');
  }
};

/** Read the clipboard data for `format` as raw bytes, or `undefined` if absent. */
const getClipboardBytes = (format: number): Uint8Array | undefined => {
  const kernel32 = loadKernel32().symbols;
  const user32 = loadUser32().symbols;
  if (user32.IsClipboardFormatAvailable(format) === 0) {
    return undefined;
  }
  const handle = user32.GetClipboardData(format);
  if (handle === 0n) {
    return undefined;
  }
  const source = kernel32.GlobalLock(handle);
  if (source === null) {
    return undefined;
  }
  const size = Number(kernel32.GlobalSize(handle));
  // Copy out of the clipboard-owned block before unlocking (we must not retain it).
  const bytes = new Uint8Array(toArrayBuffer(source, 0, size)).slice();
  kernel32.GlobalUnlock(handle);
  return bytes;
};

/** Decode UTF-8 clipboard bytes (CF_HTML), trimming a trailing NUL if present. */
const decodeUtf8 = (bytes: Uint8Array): string =>
  new TextDecoder().decode(bytes).replace(/\0[\s\S]*$/, '');

const bitmapToPackedDib = (handle: bigint, width: number, height: number): Uint8Array => {
  const gdip = loadGdiplus().symbols;
  const rect = new Uint8Array(16); // GpRect { INT X, Y, Width, Height }
  const rectView = new DataView(rect.buffer);
  rectView.setInt32(8, width, true);
  rectView.setInt32(12, height, true);
  const data = new Uint8Array(32); // BitmapData { Width, Height, Stride@8, PixelFormat, Scan0@16, Reserved }
  // The view first and the arrays themselves to each call: UnlockBits reads data again (S09-01).
  const dataView = new DataView(data.buffer);
  if (
    gdip.GdipBitmapLockBits(handle, rect, IMAGE_LOCK_MODE_READ, PIXEL_FORMAT_32BPP_ARGB, data) !==
    GDIP_OK
  ) {
    throw new FFIError('clipboard: GdipBitmapLockBits failed');
  }
  const stride = Math.abs(dataView.getInt32(8, true));
  const scan0 = dataView.getBigUint64(16, true);
  const pixels = new Uint8Array(
    toArrayBuffer(Number(scan0) as Pointer, 0, stride * height),
  ).slice();
  gdip.GdipBitmapUnlockBits(handle, data);
  return buildPackedDib(width, height, pixels, stride);
};

/**
 * DIBs a live GDI+ bitmap reads in place (GdipCreateBitmapFromGdiDib does not copy the
 * pixels). A local's last use is the create call, so an optimised frame could let GC free
 * it mid-encode; membership here keeps it reachable until GdipDisposeImage.
 */
const pinnedDibs = new Set<Uint8Array>();

/** The packed DIB for `png`, or `undefined` (warned) when it cannot be decoded. */
const dibFromPng = (png: Uint8Array): Uint8Array | undefined => {
  const decoded = windowsNativeImageBackend.decode(png);
  if (decoded.empty) {
    log.warn('clipboard: an image could not be decoded; it was not written');
    return undefined;
  }
  try {
    return bitmapToPackedDib(decoded.handle, decoded.width, decoded.height);
  } finally {
    loadGdiplus().symbols.GdipDisposeImage(decoded.handle);
  }
};

/** NUL-terminated for readers that treat the block as a C string; EndHTML precedes it. */
const cfHtmlBytes = (markup: string): Uint8Array =>
  new TextEncoder().encode(`${buildCfHtml(markup)}\0`);

export const windowsClipboardBackend: ClipboardBackend = {
  readText(): string {
    return withClipboard('', () => {
      const bytes = getClipboardBytes(CF_UNICODETEXT);
      return bytes === undefined ? '' : fromWide(bytes);
    });
  },

  writeText(text: string): void {
    withClipboard(undefined, () => {
      loadUser32().symbols.EmptyClipboard();
      setClipboardBytes(CF_UNICODETEXT, wstr(text));
    });
  },

  readHTML(): string {
    return withClipboard('', () => {
      const bytes = getClipboardBytes(cfHtmlFormat());
      return bytes === undefined ? '' : extractCfHtmlFragment(decodeUtf8(bytes));
    });
  },

  writeHTML(markup: string): void {
    withClipboard(undefined, () => {
      loadUser32().symbols.EmptyClipboard();
      setClipboardBytes(cfHtmlFormat(), cfHtmlBytes(markup));
    });
  },

  readImage(): Uint8Array {
    const dib = withClipboard(undefined, () => getClipboardBytes(CF_DIB));
    if (dib === undefined || !dibIsComplete(dib)) {
      return new Uint8Array(0);
    }
    ensureGdiplus();
    const gdip = loadGdiplus().symbols;
    const out = new BigUint64Array(1);
    pinnedDibs.add(dib);
    // subarray() may move a small dib's storage, so it runs before any pointer to dib is taken.
    const bits = dib.subarray(dibBitsOffset(dib));
    const status = gdip.GdipCreateBitmapFromGdiDib(dib, bits, out);
    const handle = status === GDIP_OK ? (out[0] ?? 0n) : 0n;
    try {
      return windowsNativeImageBackend.encodePng(handle);
    } finally {
      if (handle !== 0n) {
        gdip.GdipDisposeImage(handle);
      }
      pinnedDibs.delete(dib);
    }
  },

  writeImage(bytes: Uint8Array): void {
    const dib = dibFromPng(bytes);
    if (dib !== undefined) {
      withClipboard(undefined, () => {
        loadUser32().symbols.EmptyClipboard();
        setClipboardBytes(CF_DIB, dib);
      });
    }
  },

  write({ text, html, image }: ClipboardData): void {
    const dib = image === undefined ? undefined : dibFromPng(image);
    withClipboard(undefined, () => {
      loadUser32().symbols.EmptyClipboard();
      if (text !== undefined) {
        setClipboardBytes(CF_UNICODETEXT, wstr(text));
      }
      if (html !== undefined) {
        setClipboardBytes(cfHtmlFormat(), cfHtmlBytes(html));
      }
      if (dib !== undefined) {
        setClipboardBytes(CF_DIB, dib);
      }
    });
  },

  availableFormats(): string[] {
    return withClipboard<string[]>([], () => {
      const user32 = loadUser32().symbols;
      const has = (format: number): boolean => user32.IsClipboardFormatAvailable(format) !== 0;
      const formats: string[] = [];
      if (has(CF_UNICODETEXT) || has(CF_TEXT)) {
        formats.push('text/plain');
      }
      if (has(cfHtmlFormat())) {
        formats.push('text/html');
      }
      if (has(CF_DIB) || has(CF_BITMAP)) {
        formats.push('image/png');
      }
      return formats;
    });
  },

  clear(): void {
    withClipboard(undefined, () => {
      loadUser32().symbols.EmptyClipboard();
    });
  },
};
