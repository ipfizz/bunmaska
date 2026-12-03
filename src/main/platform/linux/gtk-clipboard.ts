import { CString, type Pointer, ptr } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import type { ClipboardBackend, ClipboardData } from '../services';
import { cstr } from '../cstr';
import { loadGdkFFI } from './gdk-ffi';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { drainStreamAsync, drainStreamBytesAsync, realAsyncStreamReader } from './gio-stream';
import { getClipboard, READ_DEADLINE_MS, readMime, readText } from './gtk-clipboard-read';

// GDK 4 clipboard writes and the backend; reads, and why they never block: gtk-clipboard-read.ts.

const TEXT_MIME = 'text/plain;charset=utf-8';
const HTML_MIME = 'text/html';
const IMAGE_PNG_MIME = 'image/png';

/** A `GdkContentProvider` (+1) serving raw `bytes` under `mime`. */
const providerFor = (mime: string, bytes: Uint8Array): Pointer => {
  const glib = loadGlibFFI();
  // `g_bytes_new` copies, so `bytes` need only outlive that call.
  const gbytes = glib.symbols.g_bytes_new(bytes.length === 0 ? null : ptr(bytes), bytes.length);
  if (gbytes === null) {
    throw new FFIError('g_bytes_new() returned null');
  }
  const provider = loadGdkFFI().symbols.gdk_content_provider_new_for_bytes(cstr(mime), gbytes);
  // The provider took its own ref on the GBytes.
  glib.symbols.g_bytes_unref(gbytes);
  if (provider === null) {
    throw new FFIError('gdk_content_provider_new_for_bytes() returned null');
  }
  return provider;
};

/** Install `provider` (+1, consumed) as the clipboard's whole content. */
const install = (provider: Pointer): void => {
  // set_content takes its own ref; drop ours or every write leaks the provider and its payload.
  loadGdkFFI().symbols.gdk_clipboard_set_content(getClipboard(), provider);
  loadGObjectFFI().symbols.g_object_unref(provider);
};

/** Exact UTF-8 bytes, no trailing NUL. */
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** One provider per format, offered as a union so a paste target picks what it reads. */
const write = ({ text, html, image }: ClipboardData): void => {
  const providers: Pointer[] = [];
  if (text !== undefined) {
    providers.push(providerFor(TEXT_MIME, utf8(text)));
  }
  if (html !== undefined) {
    providers.push(providerFor(HTML_MIME, utf8(html)));
  }
  if (image !== undefined) {
    providers.push(providerFor(IMAGE_PNG_MIME, image));
  }
  const [only] = providers;
  if (only === undefined) {
    clear();
  } else if (providers.length === 1) {
    install(only);
  } else {
    const array = BigUint64Array.from(providers, (provider) => BigInt(provider));
    const union = loadGdkFFI().symbols.gdk_content_provider_new_union(array, providers.length);
    if (union === null) {
      throw new FFIError('gdk_content_provider_new_union() returned null');
    }
    install(union);
  }
};

const writeText = (text: string): void => install(providerFor(TEXT_MIME, utf8(text)));

const writeHTML = (markup: string): void => install(providerFor(HTML_MIME, utf8(markup)));

const writeImage = (png: Uint8Array): void => install(providerFor(IMAGE_PNG_MIME, png));

const readHTML = (): Promise<string> =>
  readMime(
    HTML_MIME,
    (stream) => drainStreamAsync(realAsyncStreamReader(stream, READ_DEADLINE_MS)),
    '',
  );

const readImage = (): Promise<Uint8Array> =>
  readMime(
    IMAGE_PNG_MIME,
    (stream) => drainStreamBytesAsync(realAsyncStreamReader(stream, READ_DEADLINE_MS)),
    new Uint8Array(0),
  );

/** Electron-style MIME names from `gdk_content_formats_to_string` (GType names dropped). */
export const formatsFromGdk = (text: string): string[] => [
  ...new Set(
    text
      .split(/\s+/)
      .filter((token) => token.includes('/'))
      .map((mime) => mime.split(';')[0] as string),
  ),
];

const availableFormats = (): string[] => {
  const gdk = loadGdkFFI();
  const glib = loadGlibFFI();
  const formats = gdk.symbols.gdk_clipboard_get_formats(getClipboard());
  if (formats === null) {
    return [];
  }
  const cstrPtr = gdk.symbols.gdk_content_formats_to_string(formats);
  if (cstrPtr === null) {
    return [];
  }
  const text = new CString(cstrPtr).toString();
  glib.symbols.g_free(cstrPtr);
  return formatsFromGdk(text);
};

const clear = (): void => {
  const gdk = loadGdkFFI();
  const clipboard = getClipboard();
  gdk.symbols.gdk_clipboard_set_content(clipboard, null);
};

export const linuxClipboardBackend: ClipboardBackend = {
  readText,
  writeText,
  readHTML,
  writeHTML,
  readImage,
  writeImage,
  write,
  availableFormats,
  clear,
};
