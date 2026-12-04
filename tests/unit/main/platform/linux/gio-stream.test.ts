import { describe, expect, test } from 'bun:test';
import {
  type AsyncStreamReader,
  drainStreamAsync,
} from '../../../../../src/main/platform/linux/gio-stream';
import { settled } from '../../../../helpers/settled';

describe('drainStreamAsync (injected AsyncStreamReader, no real GInputStream)', () => {
  /** A reader resolving the given chunks in order, then EOF; records close(). */
  const makeReader = (
    chunks: Uint8Array[],
  ): { reader: AsyncStreamReader; closed: () => number } => {
    let index = 0;
    let closed = 0;
    return {
      reader: {
        read: () => Promise.resolve(chunks[index++] ?? new Uint8Array(0)),
        close: () => {
          closed += 1;
        },
      },
      closed: () => closed,
    };
  };

  test('concatenates multi-chunk reads and UTF-8 decodes them', async () => {
    const enc = new TextEncoder();
    const { reader, closed } = makeReader([enc.encode('<b>café'), enc.encode(' & co</b>')]);
    expect(await drainStreamAsync(reader)).toBe('<b>café & co</b>');
    expect(closed()).toBe(1);
  });

  test('decodes a multibyte char split across a chunk boundary (bytes joined before decode)', async () => {
    // '🎉' is 4 UTF-8 bytes (F0 9F 8E 89); split it 2/2 across two chunks.
    const party = new TextEncoder().encode('🎉'); // length 4
    const { reader } = makeReader([party.slice(0, 2), party.slice(2, 4)]);
    expect(await drainStreamAsync(reader)).toBe('🎉');
  });

  test('returns empty string and still closes when the stream is immediately EOF', async () => {
    const { reader, closed } = makeReader([]);
    expect(await drainStreamAsync(reader)).toBe('');
    expect(closed()).toBe(1);
  });

  test('a stalled chunk yields nothing rather than a truncated payload, and closes', async () => {
    let closed = 0;
    const chunks: Array<Uint8Array | null> = [new TextEncoder().encode('<b>half'), null];
    const reader: AsyncStreamReader = {
      read: () =>
        Promise.resolve(chunks.length === 0 ? new Uint8Array(0) : (chunks.shift() ?? null)),
      close: () => {
        closed += 1;
      },
    };
    expect(await drainStreamAsync(reader)).toBe('');
    expect(closed).toBe(1);
  });

  test('still closes the stream when a read rejects (finally path)', async () => {
    let closed = 0;
    const reader: AsyncStreamReader = {
      read: () => Promise.reject(new Error('boom')),
      close: () => {
        closed += 1;
      },
    };
    expect(await settled(drainStreamAsync(reader))).toThrow('boom');
    expect(closed).toBe(1);
  });
});
