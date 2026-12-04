import type { Pointer } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import {
  settleReadStream,
  settleReadText,
} from '../../../../../src/main/platform/linux/gtk-clipboard-read';

describe('settleReadStream (injected finish + async drain, no real clipboard)', () => {
  test('drains the stream when finish yields a non-null GInputStream*', async () => {
    const value = await settleReadStream({
      empty: '',
      result: 1 as unknown as Pointer,
      finish: () => 42 as unknown as Pointer,
      drain: (stream) => {
        expect(stream).toBe(42 as unknown as Pointer);
        return Promise.resolve('<p>html</p>');
      },
    });
    expect(value).toBe('<p>html</p>');
  });

  test('returns empty string when finish yields null (no matching format)', async () => {
    const value = await settleReadStream({
      empty: '',
      result: 0 as unknown as Pointer,
      finish: () => null,
      drain: () => {
        throw new Error('drain must not run on a null stream');
      },
    });
    expect(value).toBe('');
  });

  test('returns empty string when finish throws (GError path)', async () => {
    const value = await settleReadStream({
      empty: '',
      result: 0 as unknown as Pointer,
      finish: () => {
        throw new Error('read failed');
      },
      drain: () => Promise.resolve('/should/not/return'),
    });
    expect(value).toBe('');
  });
});

describe('settleReadText (injected finish-fn, no real clipboard)', () => {
  test('returns the read string when the injected finish-fn yields a non-null char*', () => {
    const fakeResult = 7 as unknown as Pointer;
    const value = settleReadText({
      result: fakeResult,
      finish: (r) => {
        expect(r).toBe(fakeResult);
        return 99 as unknown as Pointer;
      },
      readString: (ptr) => {
        expect(ptr).toBe(99 as unknown as Pointer);
        return 'clipboard text';
      },
    });
    expect(value).toBe('clipboard text');
  });

  test('returns empty string when the injected finish-fn yields null (empty/none)', () => {
    const value = settleReadText({
      result: 0 as unknown as Pointer,
      finish: () => null,
      readString: () => {
        throw new Error('readString must not be called on a null char*');
      },
    });
    expect(value).toBe('');
  });

  test('returns empty string when finish throws (GError path)', () => {
    const value = settleReadText({
      result: 0 as unknown as Pointer,
      finish: () => {
        throw new Error('read failed');
      },
      readString: () => '/should/not/return',
    });
    expect(value).toBe('');
  });
});
