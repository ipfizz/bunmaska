import { describe, expect, test } from 'bun:test';
import { createIpcRenderer } from '../../../src/renderer/api/ipc-renderer';
import {
  type ContextBridgeTransport,
  createContextBridge,
} from '../../../src/renderer/api/context-bridge';
import {
  CHANNEL_GLOBAL_KEY,
  generatePageWorldStub,
  toIsolatedEvent,
  toPageEvent,
} from '../../../src/renderer/api/cross-world-bridge';
import {
  type CustomEventCtor,
  type EventScope,
  installCrossWorldHost,
} from '../../../src/renderer/api/cross-world-host';

/** One mock `document` is the channel both worlds share; only JSON text crosses it. */
// Bridge promises are awaited directly: bun 1.4.2 spins at 100% CPU when a test times out
// inside `expect(promise).resolves`, so a regression would hang instead of failing.

/** A minimal shared event bus standing in for `document`. */
class MockDocument implements EventScope {
  readonly #listeners = new Map<string, Array<(e: { detail?: unknown }) => void>>();

  addEventListener(type: string, listener: (e: { detail?: unknown }) => void): void {
    const list = this.#listeners.get(type) ?? [];
    list.push(listener);
    this.#listeners.set(type, list);
  }

  dispatchEvent(event: { type: string; detail?: unknown }): boolean {
    for (const listener of this.#listeners.get(event.type) ?? []) {
      listener({ detail: event.detail });
    }
    return true;
  }
}

/** A CustomEvent shim carrying type + detail. */
const MockCustomEvent: CustomEventCtor = class {
  readonly type: string;
  readonly detail?: unknown;
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
  }
};

const CHANNEL = '__test_channel';

/** A page world: the `window`-like global plus a typed read of `window[key]`. */
type PageWorld = {
  /** Read a materialised surface off the page `window` (avoids index-signature access). */
  read<T>(key: string): T;
};

/** A fresh `window`-like global running the page stub over the shared mock document. */
const makePageWorld = (
  doc: MockDocument,
  setTimeoutImpl: (fn: () => void) => unknown = setTimeout,
  win: Record<string, unknown> = {},
  errors: unknown[][] = [],
): PageWorld => {
  const factory = new Function(
    'window',
    'document',
    'CustomEvent',
    'setTimeout',
    'console',
    generatePageWorldStub(CHANNEL),
  );
  factory(win, doc, MockCustomEvent, setTimeoutImpl, {
    error: (...args: unknown[]) => errors.push(args),
  });
  return { read: <T>(key: string): T => win[key] as T };
};

const makeIsolatedHost = (doc: MockDocument) =>
  installCrossWorldHost(CHANNEL, doc, MockCustomEvent);

const transport = (doc: MockDocument): ContextBridgeTransport => ({
  channelId: CHANNEL,
  scope: doc,
  CustomEventImpl: MockCustomEvent,
});

/** Expose `api` from a fresh preload and read what a fresh page world got. */
const exposeToPage = <T>(api: unknown): T => {
  const doc = new MockDocument();
  const page = makePageWorld(doc);
  createContextBridge(transport(doc)).exposeInMainWorld('api', api);
  return page.read<T>('api');
};

describe('contextBridge.exposeInMainWorld (cross-world)', () => {
  test('throws when no cross-world channel is available', () => {
    expect(() => createContextBridge().exposeInMainWorld('x', { a: 1 })).toThrow(/channel/i);
  });

  test('throws if the key is already exposed', () => {
    const doc = new MockDocument();
    const bridge = createContextBridge(transport(doc));
    bridge.exposeInMainWorld('api', { a: () => 1 });
    expect(() => bridge.exposeInMainWorld('api', { b: () => 2 })).toThrow(/already/i);
  });

  test("refuses a key the window already has, with Electron's error", () => {
    const doc = new MockDocument();
    const bridge = createContextBridge(transport(doc));
    // The host's world shares WebKit's own globals with the page, so it answers for it.
    expect(() => bridge.exposeInMainWorld('CustomEvent', { a: 1 })).toThrow(
      'Cannot bind an API on top of an existing property on the window object',
    );
  });

  test('a page global defined before a late expose is kept, and the refusal is logged', async () => {
    const doc = new MockDocument();
    const errors: unknown[][] = [];
    const page = makePageWorld(doc, setTimeout, { api: 'page-owned' }, errors);
    createContextBridge(transport(doc)).exposeInMainWorld('api', { a: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(page.read<string>('api')).toBe('page-owned');
    expect(errors).toHaveLength(1);
    expect(String(errors[0]?.[0])).toContain('Cannot bind an API on top of an existing property');
  });

  test('shares the injected host, so a key exposed through both paths collides', () => {
    const doc = new MockDocument();
    const globals = {
      __bunmaska: { exposeInMainWorld: makeIsolatedHost(doc) },
      [CHANNEL_GLOBAL_KEY]: CHANNEL,
      document: doc,
      CustomEvent: MockCustomEvent,
    };
    const saved = Object.keys(globals).map((name) => [name, Reflect.get(globalThis, name)]);
    Object.assign(globalThis, globals);
    try {
      globals.__bunmaska.exposeInMainWorld('api', { a: () => 1 });
      expect(() => createContextBridge().exposeInMainWorld('api', { b: () => 2 })).toThrow(
        /already/i,
      );
    } finally {
      for (const [name, value] of saved) {
        Reflect.set(globalThis, name as string, value);
      }
    }
  });

  test('a page call returns the preload function result synchronously', () => {
    const api = exposeToPage<{ add: (a: number, b: number) => number }>({
      add: (a: number, b: number) => a + b,
    });
    expect(api.add(20, 22)).toBe(42);
  });

  test('a thrown error is thrown in the page as an Error with its name and message', () => {
    const api = exposeToPage<{ boom: () => never }>({
      boom: () => {
        throw new RangeError('kaboom');
      },
    });
    let caught: unknown;
    try {
      api.boom();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect([(caught as Error).name, (caught as Error).message]).toEqual(['RangeError', 'kaboom']);
  });

  test('a returned promise reaches the page as a promise that settles the same way', async () => {
    const api = exposeToPage<{ later: () => Promise<string>; failing: () => Promise<never> }>({
      later: () => Promise.resolve('done'),
      failing: () => Promise.reject(new TypeError('bad')),
    });
    expect(await api.later()).toBe('done');
    const failure = await api.failing().catch((error: Error) => [error.name, error.message]);
    expect(failure).toEqual(['TypeError', 'bad']);
  });

  test('non-function values are deep-copied into the page object', () => {
    const source = { nested: { n: 1 } };
    const api = exposeToPage<{ data: { nested: { n: number } }; version: number }>({
      data: source,
      version: 3,
    });
    expect(api.version).toBe(3);
    expect(api.data).toEqual({ nested: { n: 1 } });
    expect(api.data).not.toBe(source);
  });

  test('the page world never holds a reference to the real handler', () => {
    const realHandler = (): string => 'secret';
    const api = exposeToPage<{ ping: unknown }>({ ping: realHandler });
    expect(api.ping).not.toBe(realHandler);
    expect(typeof api.ping).toBe('function');
  });

  test('any value type can be exposed, as in Electron', () => {
    const doc = new MockDocument();
    const page = makePageWorld(doc);
    const bridge = createContextBridge(transport(doc));
    bridge.exposeInMainWorld('platform', 'darwin');
    bridge.exposeInMainWorld('isDev', false);
    bridge.exposeInMainWorld('flags', ['a', 'b']);
    bridge.exposeInMainWorld('twice', (n: number) => n * 2);
    expect([page.read('platform'), page.read('isDev'), page.read('flags')]).toEqual([
      'darwin',
      false,
      ['a', 'b'],
    ]);
    expect(page.read<(n: number) => number>('twice')(21)).toBe(42);
  });
});

describe('functions and promises cross both ways', () => {
  test('a page callback runs when the preload calls it later, and its result comes back', () => {
    const doc = new MockDocument();
    const page = makePageWorld(doc);
    let stored: ((n: number) => unknown) | undefined;
    createContextBridge(transport(doc)).exposeInMainWorld('api', {
      onTick: (callback: (n: number) => unknown) => {
        stored = callback;
      },
    });
    const seen: number[] = [];
    page.read<{ onTick: (cb: (n: number) => number) => void }>('api').onTick((n) => {
      seen.push(n);
      return n + 1;
    });
    expect(stored?.(5)).toBe(6);
    expect(seen).toEqual([5]);
  });

  test('a function the preload returns is callable from the page', () => {
    const listeners = new Set<unknown>();
    const api = exposeToPage<{ on: (cb: () => void) => () => void; count: () => number }>({
      on: (callback: unknown) => {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      count: () => listeners.size,
    });
    const off = api.on(() => undefined);
    expect(api.count()).toBe(1);
    off();
    expect(api.count()).toBe(0);
  });

  test('a nested object is copied with its functions called on their own object', () => {
    const api = exposeToPage<{ ipc: { send: (x: string) => string } }>({
      ipc: {
        prefix: 'ipc:',
        send(this: { prefix: string }, x: string) {
          return this.prefix + x;
        },
      },
    });
    expect(api.ipc.send('ping')).toBe('ipc:ping');
  });

  test('a page promise passed to the preload arrives as a promise that settles with it', async () => {
    let received: unknown;
    const api = exposeToPage<{ wait: (p: Promise<string>) => void }>({
      wait: (promise: unknown) => {
        received = promise;
      },
    });
    let settle: (value: string) => void = () => undefined;
    const sent = new Promise<string>((resolve) => {
      settle = resolve;
    });
    api.wait(sent);
    expect(received).toBeInstanceOf(Promise);
    expect(received).not.toBe(sent);
    settle('page value');
    expect(await (received as Promise<string>)).toBe('page value');
  });

  test('a promise in the exposed api settles even if it settled before the page attached', async () => {
    const doc = new MockDocument();
    makeIsolatedHost(doc)('api', { ready: Promise.resolve('up') });
    await Bun.sleep(0);
    const page = makePageWorld(doc);
    expect(await page.read<{ ready: Promise<string> }>('api').ready).toBe('up');
  });

  test('a returned promise that settles after page timers fired still settles', async () => {
    const doc = new MockDocument();
    const timers: Array<() => void> = [];
    const page = makePageWorld(doc, (fn) => timers.push(fn));
    let finish: (value: string) => void = () => undefined;
    createContextBridge(transport(doc)).exposeInMainWorld('api', {
      save: () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    });
    const call = page.read<{ save: () => Promise<string> }>('api').save();
    await Bun.sleep(0);
    for (const fire of timers.splice(0)) {
      fire();
    }
    finish('saved');
    expect(await call).toBe('saved');
  });

  test('an argument the bridge cannot copy throws at the call', () => {
    const api = exposeToPage<{ take: (value: unknown) => void }>({ take: () => undefined });
    expect(() => api.take(new WeakMap())).toThrow(/could not be cloned/);
  });
});

describe('resilient host<->page handshake (both orderings)', () => {
  const flush = (): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, 5);
    });

  test('host installed BEFORE the page stub: surface still materialises', async () => {
    const doc = new MockDocument();
    const expose = makeIsolatedHost(doc);
    expose('myApi', { add: (a: number, b: number) => a + b, version: 9 });
    const page = makePageWorld(doc);
    await flush();
    const api = page.read<{ add: (a: number, b: number) => number; version: number }>('myApi');
    expect(api.version).toBe(9);
    expect(api.add(20, 22)).toBe(42);
  });

  test('page stub installed BEFORE the host: surface still materialises', async () => {
    const doc = new MockDocument();
    const page = makePageWorld(doc);
    const expose = makeIsolatedHost(doc);
    expose('myApi', { add: (a: number, b: number) => a + b, version: 11 });
    await flush();
    const api = page.read<{ add: (a: number, b: number) => number; version: number }>('myApi');
    expect(api.version).toBe(11);
    expect(api.add(1, 2)).toBe(3);
  });
});

describe('page object hardening', () => {
  test('the exposed object, its nested objects and its functions are frozen', () => {
    const api = exposeToPage<{ ping: () => string; data: { nested: { n: number } } }>({
      ping: () => 'pong',
      data: { nested: { n: 1 } },
    });
    expect([api, api.ping, api.data, api.data.nested].map((v) => Object.isFrozen(v))).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  test('a typed-array value materialises intact', () => {
    const api = exposeToPage<{ bytes: Uint8Array }>({ bytes: new Uint8Array([1, 2]) });
    expect(api.bytes).toEqual(new Uint8Array([1, 2]));
  });

  test('a cyclic value is refused at expose time, naming the key', () => {
    const tree: { name: string; self?: unknown } = { name: 'root' };
    tree.self = tree;
    const bridge = createContextBridge(transport(new MockDocument()));
    expect(() => bridge.exposeInMainWorld('myApi', { tree })).toThrow(/"myApi".*circular/);
  });

  test('an inherited function never reaches the page', () => {
    const api = exposeToPage<Record<string, unknown>>(
      Object.assign(Object.create({ secret: () => 'SECRET' }), { ping: () => 'pong' }),
    );
    expect(Object.keys(api)).toEqual(['ping']);
    expect(api['secret']).toBeUndefined();
  });

  test('a forged call to a function the preload never shared is refused', () => {
    const doc = new MockDocument();
    makeIsolatedHost(doc)('api', { ping: () => 'pong' });
    const replies: unknown[] = [];
    doc.addEventListener(toPageEvent(CHANNEL), (e) => replies.push(JSON.parse(String(e.detail))));
    doc.dispatchEvent({
      type: toIsolatedEvent(CHANNEL),
      detail: JSON.stringify({ t: 'call', id: 99, fn: 12345, args: [] }),
    });
    expect(replies).toEqual([expect.objectContaining({ t: 'reply', id: 99, ok: false })]);
  });

  test('a __proto__ key in a page argument stays an own property in the preload', () => {
    let received: object | undefined;
    const api = exposeToPage<{ take: (value: unknown) => void }>({
      take: (value: object) => {
        received = value;
      },
    });
    api.take(JSON.parse('{"__proto__":{"polluted":true}}'));
    expect(Object.getPrototypeOf(received)).toBe(Object.prototype);
    expect(Object.keys(received ?? {})).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  test('an exposed ipcRenderer reaches the page as an empty object, as in Electron', () => {
    expect(exposeToPage<object>({ ipcRenderer: createIpcRenderer() })).toEqual({
      ipcRenderer: {},
    });
  });

  test('a prototype-pollution member name is rejected at expose time', () => {
    const doc = new MockDocument();
    const expose = makeIsolatedHost(doc);
    expect(() => expose('myApi', { constructor: () => 1 })).toThrow(/not allowed/i);
    expect(() => expose('other', { prototype: 1 })).toThrow(/not allowed/i);
  });
});
