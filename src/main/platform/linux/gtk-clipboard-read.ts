import { CString, type Pointer, ptr } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { cstr } from '../cstr';
import { runAsyncReadyWithin } from './gasync';
import { loadGdkFFI } from './gdk-ffi';
import { loadGlibFFI } from './glib-ffi';

/**
 * GDK 4 clipboard reads. Stream reads MUST drain asynchronously (D033): an own-process read is fed
 * by a writer GTask that runs only when the pumped GMainContext iterates, so a synchronous read
 * deadlocks the one thread that could feed it (a multi-hour CI hang).
 */

/**
 * How long one GDK answer or one chunk may take. Per step, not per read: an own-process read
 * moves one chunk per pump tick, so a large image can take seconds in all.
 */
export const READ_DEADLINE_MS = 5000;

/** Throws without a default display. */
export const getClipboard = (): Pointer => {
  const gdk = loadGdkFFI();
  const display = gdk.symbols.gdk_display_get_default();
  if (display === null) {
    throw new FFIError(
      'gdk_display_get_default() returned null (no display / GTK not initialised)',
    );
  }
  const clipboard = gdk.symbols.gdk_display_get_clipboard(display);
  if (clipboard === null) {
    throw new FFIError('gdk_display_get_clipboard() returned null');
  }
  return clipboard;
};

export type SettleReadTextArgs = {
  readonly result: Pointer;
  /** Calls `gdk_clipboard_read_text_finish`; null when there is no text. */
  readonly finish: (result: Pointer) => Pointer | null;
  /** Reads, then frees, a non-null `char*`. */
  readonly readString: (text: Pointer) => string;
};

/** The clipboard text; `''` for a null `char*` or a throwing `finish`. */
export const settleReadText = (args: SettleReadTextArgs): string => {
  let text: Pointer | null;
  try {
    text = args.finish(args.result);
  } catch {
    return '';
  }
  return text === null ? '' : args.readString(text);
};

/** Reads, then `g_free`s, a transfer-full `char*`. */
const readGString = (text: Pointer): string => {
  const value = new CString(text).toString();
  loadGlibFFI().symbols.g_free(text);
  return value;
};

export type SettleReadStreamArgs<T> = {
  readonly result: Pointer;
  /** Calls `gdk_clipboard_read_finish`; null when no offered format matches. */
  readonly finish: (result: Pointer) => Pointer | null;
  readonly drain: (stream: Pointer) => Promise<T>;
  readonly empty: T;
};

/** The payload; `empty` for a null stream or a throwing `finish`. */
export const settleReadStream = async <T>(args: SettleReadStreamArgs<T>): Promise<T> => {
  let stream: Pointer | null;
  try {
    stream = args.finish(args.result);
  } catch {
    return args.empty;
  }
  return stream === null ? args.empty : args.drain(stream);
};

/** Resolves `''` when the owner does not answer in time, as Electron's read does. */
export const readText = (): Promise<string> =>
  runAsyncReadyWithin(
    READ_DEADLINE_MS,
    '',
    (callback, cancellable) =>
      loadGdkFFI().symbols.gdk_clipboard_read_text_async(
        getClipboard(),
        cancellable,
        callback,
        null,
      ),
    (result) =>
      settleReadText({
        result,
        finish: (r) => loadGdkFFI().symbols.gdk_clipboard_read_text_finish(getClipboard(), r, null),
        readString: readGString,
      }),
  );

/** `[mime, NULL]` per MIME type, built once and kept: GDK reads it during the call. */
const mimeLists = new Map<string, { readonly mime: Uint8Array; readonly list: BigUint64Array }>();

const mimeList = (mime: string): BigUint64Array => {
  let entry = mimeLists.get(mime);
  if (entry === undefined) {
    const bytes = cstr(mime);
    entry = { mime: bytes, list: new BigUint64Array([BigInt(ptr(bytes)), 0n]) };
    mimeLists.set(mime, entry);
  }
  return entry.list;
};

/** One MIME type's bytes through `drain`; `empty` when nothing matches or the owner stalls. */
export const readMime = <T>(
  mime: string,
  drain: (stream: Pointer) => Promise<T>,
  empty: T,
): Promise<T> =>
  runAsyncReadyWithin(
    READ_DEADLINE_MS,
    empty,
    (callback, cancellable) =>
      loadGdkFFI().symbols.gdk_clipboard_read_async(
        getClipboard(),
        ptr(mimeList(mime)),
        0,
        cancellable,
        callback,
        null,
      ),
    (result) =>
      settleReadStream({
        result,
        finish: (r) =>
          loadGdkFFI().symbols.gdk_clipboard_read_finish(getClipboard(), r, null, null),
        drain,
        empty,
      }),
  );
