import { type Pointer, toArrayBuffer } from 'bun:ffi';
import { runAsyncReady, runAsyncReadyWithin } from './gasync';
import { loadGioFFI } from './gio-ffi';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';

// Draining a GInputStream with async reads only: a stream the pumped GMainContext feeds would
// deadlock a sync read (D033).

const STREAM_CHUNK_SIZE = 65536;
/** Runaway guard: about 1 GiB at the chunk size. */
const MAX_STREAM_CHUNKS = 16384;

/** Async chunk reads over one `GInputStream`. */
export type AsyncStreamReader = {
  /** Up to `count` bytes: empty at EOF (or a swallowed read error), null when the owner stalled. */
  read(count: number): Promise<Uint8Array | null>;
  /** Idempotent. */
  close(): void;
};

/** Strictly serial, so only one native read is ever in flight; always closes the reader. */
export const drainStreamBytesAsync = async (reader: AsyncStreamReader): Promise<Uint8Array> => {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (let i = 0; i < MAX_STREAM_CHUNKS; i++) {
      const chunk = await reader.read(STREAM_CHUNK_SIZE);
      if (chunk === null) {
        return new Uint8Array(0); // a stalled owner yields nothing, never a truncated payload
      }
      if (chunk.length === 0) {
        break;
      }
      chunks.push(chunk);
      total += chunk.length;
    }
  } finally {
    reader.close();
  }
  return Buffer.concat(chunks, total);
};

/** Decodes after concatenating, so a multibyte char split across two chunks survives. */
export const drainStreamAsync = async (reader: AsyncStreamReader): Promise<string> =>
  new TextDecoder().decode(await drainStreamBytesAsync(reader));

/**
 * Takes a transfer-full `GInputStream*`; one fresh callback per chunk, never re-armed (D033). A
 * chunk that takes longer than `deadlineMs` reads as a stalled owner.
 */
export const realAsyncStreamReader = (stream: Pointer, deadlineMs?: number): AsyncStreamReader => {
  const gio = loadGioFFI();
  const glib = loadGlibFFI();
  let closed = false;

  const finishChunk = (result: Pointer): Uint8Array => {
    const gbytes = gio.symbols.g_input_stream_read_bytes_finish(stream, result, null);
    if (gbytes === null) {
      return new Uint8Array(0); // a failed read ends the drain like EOF
    }
    const size = Number(glib.symbols.g_bytes_get_size(gbytes));
    const data = size === 0 ? null : glib.symbols.g_bytes_get_data(gbytes, null);
    // Copy out of the GBytes-owned memory before dropping the ref.
    const copy =
      data === null ? new Uint8Array(0) : new Uint8Array(toArrayBuffer(data, 0, size)).slice();
    glib.symbols.g_bytes_unref(gbytes);
    return copy;
  };

  return {
    read: (count) => {
      const start = (callback: Pointer, cancellable: Pointer | null): void =>
        gio.symbols.g_input_stream_read_bytes_async(
          stream,
          BigInt(count),
          0,
          cancellable,
          callback,
          null,
        );
      return deadlineMs === undefined
        ? runAsyncReady((callback) => start(callback, null), finishChunk)
        : runAsyncReadyWithin<Uint8Array | null>(deadlineMs, null, start, finishChunk);
    },
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      // The last unref closes the stream (g_input_stream_dispose).
      loadGObjectFFI().symbols.g_object_unref(stream);
    },
  };
};
