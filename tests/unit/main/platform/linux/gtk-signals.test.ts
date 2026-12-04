import { CFunction, type FFITypeOrString, type JSCallback, type Pointer, ptr } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import { type LogRecord, resetLogger, setLogSink } from '../../../../../src/common/logger';
import type { NativeNavigationEvent } from '../../../../../src/main/platform/native';
import {
  CLOSE_REQUEST_CB_DEF,
  closeRequestDecision,
  deferCallbackClose,
  LOAD_CHANGED_CB_DEF,
  LOAD_FAILED_CB_DEF,
  makeCloseRequestCallback,
  makeLoadCallbacks,
  makeNotifyCallback,
  NOTIFY_CB_DEF,
} from '../../../../../src/main/platform/linux/gtk-signals';
import {
  WEBKIT_LOAD_COMMITTED,
  WEBKIT_LOAD_FINISHED,
  WEBKIT_LOAD_STARTED,
} from '../../../../../src/main/platform/linux/webkitgtk-ffi';

/** Invoke a JSCallback through its native thunk, as GLib would. */
const nativeCall = (
  cb: JSCallback,
  def: { args: readonly FFITypeOrString[]; returns: FFITypeOrString },
) => {
  if (cb.ptr === null) {
    throw new Error('no thunk');
  }
  return CFunction({ ptr: cb.ptr, args: [...def.args], returns: def.returns });
};

describe('signal ABI gotchas', () => {
  test('gboolean returns are i32, not bool (close-request, load-failed)', () => {
    expect(CLOSE_REQUEST_CB_DEF.returns).toBe('i32');
    expect(LOAD_FAILED_CB_DEF.returns).toBe('i32');
  });

  test('load-changed passes the WebKitLoadEvent enum as an i32, not a pointer', () => {
    expect(LOAD_CHANGED_CB_DEF.args[1]).toBe('i32');
  });

  test('close-request returns 1 to veto (window stays) and 0 to let GTK destroy', () => {
    expect(closeRequestDecision(() => true)).toBe(1);
    expect(closeRequestDecision(() => false)).toBe(0);
  });
});

describe('a throwing handler never unwinds into GLib', () => {
  const boom = (): never => {
    throw new Error('boom');
  };

  test('a throwing notify handler returns normally and logs the error', () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    const cb = makeNotifyCallback(boom);
    try {
      expect(() => nativeCall(cb, NOTIFY_CB_DEF)(null, null, null)).not.toThrow();
      expect(records.map((r) => r.level)).toContain('error');
    } finally {
      cb.close();
      resetLogger();
    }
  });

  test('a throwing close-request handler allows the close (returns 0)', () => {
    const cb = makeCloseRequestCallback(boom);
    try {
      expect(nativeCall(cb, CLOSE_REQUEST_CB_DEF)(null, null)).toBe(0);
    } finally {
      cb.close();
    }
  });
});

describe('makeLoadCallbacks', () => {
  // GError domains are process-local quarks; these stand in for g_quark_to_string.
  const DOMAINS = ['', 'WebKitNetworkError', 'g-io-error-quark'];

  const record = () => {
    const events: NativeNavigationEvent[] = [];
    const { changed, failed } = makeLoadCallbacks(
      (event) => events.push(event),
      (quark) => DOMAINS[quark] ?? '',
    );
    const loadChanged = nativeCall(changed, LOAD_CHANGED_CB_DEF);
    const loadFailed = nativeCall(failed, LOAD_FAILED_CB_DEF);
    return {
      events,
      emitChanged: (loadEvent: number) => loadChanged(null, loadEvent, null),
      emitFailed: (error: Pointer | null, uri: Pointer | null = null) =>
        loadFailed(null, 0, uri, error, null),
      close: () => {
        changed.close();
        failed.close();
      },
    };
  };

  /** A hand-built 64-bit `GError { GQuark domain; gint code; gchar *message }`. */
  const gError = (code: number, message: string, domain = 1): { ptr: Pointer; keep: unknown[] } => {
    const text = Buffer.from(`${message}\0`);
    const buf = new ArrayBuffer(16);
    const view = new DataView(buf);
    view.setUint32(0, domain, true);
    view.setInt32(4, code, true);
    view.setBigUint64(8, BigInt(ptr(text)), true);
    return { ptr: ptr(buf), keep: [text, buf] };
  };

  test('a successful load emits start, navigate, finish, stop', () => {
    const load = record();
    load.emitChanged(WEBKIT_LOAD_STARTED);
    load.emitChanged(WEBKIT_LOAD_COMMITTED);
    load.emitChanged(WEBKIT_LOAD_FINISHED);
    load.close();
    expect(load.events.map((e) => e.type)).toEqual([
      'did-start-loading',
      'did-navigate',
      'did-finish-load',
      'did-stop-loading',
    ]);
  });

  test('a failed load names the failing URI and never emits did-finish-load after it', () => {
    const load = record();
    const error = gError(399, 'Load failed');
    const uri = Buffer.from('https://gone.test/\0');
    load.emitChanged(WEBKIT_LOAD_STARTED);
    load.emitFailed(error.ptr, ptr(uri));
    load.emitChanged(WEBKIT_LOAD_FINISHED);
    load.close();
    expect(load.events).toEqual([
      { type: 'did-start-loading' },
      {
        type: 'did-fail-load',
        errorCode: 399,
        errorDescription: 'Load failed',
        url: 'https://gone.test/',
      },
      { type: 'did-stop-loading' },
    ]);
  });

  test("a cancelled load reports Electron's ERR_ABORTED, which never fails a later load", () => {
    const load = record();
    const error = gError(302, 'Load request cancelled');
    load.emitFailed(error.ptr);
    load.close();
    expect(load.events[0]).toEqual({
      type: 'did-fail-load',
      errorCode: -3,
      errorDescription: 'Load request cancelled',
      url: '',
    });
  });

  test("a GIO error is read in its own domain: a refused connection is Chromium's -102", () => {
    const load = record();
    const error = gError(39, 'Connection refused', 2);
    load.emitFailed(error.ptr);
    load.close();
    expect(load.events[0]).toMatchObject({ type: 'did-fail-load', errorCode: -102 });
  });

  test('the next load after a failure finishes normally', () => {
    const load = record();
    load.emitFailed(null);
    load.emitChanged(WEBKIT_LOAD_FINISHED);
    load.emitChanged(WEBKIT_LOAD_STARTED);
    load.emitChanged(WEBKIT_LOAD_FINISHED);
    load.close();
    expect(load.events.map((e) => e.type)).toEqual([
      'did-fail-load',
      'did-stop-loading',
      'did-start-loading',
      'did-finish-load',
      'did-stop-loading',
    ]);
  });

  test('a NULL GError reports code -1 with an empty description', () => {
    const load = record();
    load.emitFailed(null);
    load.close();
    expect(load.events[0]).toEqual({
      type: 'did-fail-load',
      errorCode: -1,
      errorDescription: '',
      url: '',
    });
  });
});

describe('deferCallbackClose (never close a thunk inside its own invocation)', () => {
  test('does not close synchronously; closes only when the scheduled task runs', () => {
    let closed = 0;
    const cb = { close: () => (closed += 1) };
    let scheduled: (() => void) | undefined;
    deferCallbackClose([cb], (fn) => {
      scheduled = fn;
    });
    expect(closed).toBe(0);
    scheduled?.();
    expect(closed).toBe(1);
  });

  test('is a no-op (does not schedule) for an empty list', () => {
    let scheduledCount = 0;
    deferCallbackClose([], () => {
      scheduledCount += 1;
    });
    expect(scheduledCount).toBe(0);
  });

  test('closes every callback in the batch on the deferred tick', () => {
    const closes: number[] = [];
    const cbs = [0, 1, 2].map((i) => ({ close: () => closes.push(i) }));
    let scheduled: (() => void) | undefined;
    deferCallbackClose(cbs, (fn) => {
      scheduled = fn;
    });
    scheduled?.();
    expect(closes).toEqual([0, 1, 2]);
  });
});
