import { describe, expect, test } from 'bun:test';
import type {
  NativeNavigationEvent,
  NativeWindow,
  NativeWindowOptions,
} from '../../../../src/main/platform/native';
import {
  AppNavigations,
  askWindowOpen,
  Listeners,
  ReadyLatch,
  RendererBridge,
} from '../../../../src/main/platform/seam-state';

const bridge = () => {
  const delivered: string[] = [];
  return { bridge: new RendererBridge((json) => delivered.push(json)), delivered };
};

const eventOf = (type: NativeNavigationEvent['type']): NativeNavigationEvent => {
  switch (type) {
    case 'did-fail-load':
      return { type, errorCode: -105, errorDescription: 'host not found', url: '' };
    case 'page-title-updated':
      return { type, title: 'Title' };
    case 'did-start-navigation':
      return { type, url: 'https://app.test/' };
    default:
      return { type };
  }
};

const observeAll = (target: RendererBridge, types: NativeNavigationEvent['type'][]): void => {
  for (const type of types) {
    target.observe(eventOf(type));
  }
};

describe('RendererBridge', () => {
  test('a send before the bridge runs is held, not delivered', () => {
    const { bridge: b, delivered } = bridge();
    b.send('early');
    expect(delivered).toEqual([]);
  });

  test('markReady delivers the held sends in order, then later sends go straight through', () => {
    const { bridge: b, delivered } = bridge();
    b.send('one');
    b.send('two');
    b.markReady();
    b.send('three');
    expect(delivered).toEqual(['one', 'two', 'three']);
  });

  test('dom-ready or did-finish-load means the bridge runs', () => {
    for (const type of ['dom-ready', 'did-finish-load'] as const) {
      const { bridge: b, delivered } = bridge();
      b.send('early');
      observeAll(b, [type]);
      expect(delivered).toEqual(['early']);
    }
  });

  test("a main-frame commit holds sends until the new document's bridge runs", () => {
    const { bridge: b, delivered } = bridge();
    b.markReady();
    observeAll(b, ['did-start-loading', 'did-navigate']);
    b.send('racing');
    expect(delivered).toEqual([]);
    observeAll(b, ['dom-ready']);
    expect(delivered).toEqual(['racing']);
  });

  test('a load that never commits keeps the live bridge', () => {
    const { bridge: b, delivered } = bridge();
    b.markReady();
    observeAll(b, ['did-start-loading', 'did-fail-load', 'did-stop-loading']);
    b.send('after');
    expect(delivered).toEqual(['after']);
  });
});

describe('Listeners', () => {
  test('a second listener is added, never replacing the first', () => {
    const listeners = new Listeners<string>();
    const seen: string[] = [];
    listeners.add((value) => seen.push(`first ${value}`));
    listeners.add((value) => seen.push(`second ${value}`));
    listeners.emit('x');
    expect(seen).toEqual(['first x', 'second x']);
  });

  test('a throwing listener is reported and the later ones still run', () => {
    const reported: unknown[] = [];
    const listeners = new Listeners<string>((error) => reported.push(error));
    const seen: string[] = [];
    listeners.add(() => {
      throw new Error('ready-to-show bug');
    });
    listeners.add((value) => seen.push(value));
    listeners.emit('did-finish-load');
    expect(seen).toEqual(['did-finish-load']);
    expect(reported.map((error) => (error as Error).message)).toEqual(['ready-to-show bug']);
  });
});

describe('ReadyLatch', () => {
  test('callbacks wait for markReady, and later ones run at once', () => {
    const latch = new ReadyLatch();
    const order: string[] = [];
    latch.onReady(() => order.push('early'));
    expect(order).toEqual([]);
    latch.markReady();
    latch.onReady(() => order.push('late'));
    expect(order).toEqual(['early', 'late']);
  });
});

describe('AppNavigations', () => {
  test('a load the app started is claimed once, by its URL as the engine spells it', () => {
    const loads = new AppNavigations();
    loads.expect('https://App.test');
    expect(loads.claim('https://app.test/')).toBe(true);
    expect(loads.claim('https://app.test/')).toBe(false);
  });

  test("a navigation to a URL the app did not load is the page's own", () => {
    const loads = new AppNavigations();
    loads.expect('https://app.test/');
    expect(loads.claim('https://elsewhere.test/')).toBe(false);
    expect(loads.claim('https://app.test/')).toBe(true);
  });
});

describe('askWindowOpen', () => {
  const options: NativeWindowOptions = { width: 400, height: 300, title: 'popup', show: false };
  const build = () => ({ window: {} as NativeWindow, view: 'the engine view' });
  const url = 'https://popup.test/';

  test("returns the popup's view only when the callback built its window", () => {
    expect(askWindowOpen((request) => request.createWindow?.(options), { url }, build)).toBe(
      'the engine view',
    );
    expect(askWindowOpen(() => undefined, { url }, build)).toBeUndefined();
    expect(askWindowOpen(undefined, { url }, build)).toBeUndefined();
  });

  test('builds the popup once, and never after the callback returned', () => {
    let later: ((options: NativeWindowOptions) => NativeWindow) | undefined;
    let builds = 0;
    const view = askWindowOpen(
      (request) => {
        request.createWindow?.(options);
        expect(() => request.createWindow?.(options)).toThrow();
        later = request.createWindow;
      },
      { url },
      () => {
        builds += 1;
        return build();
      },
    );
    expect(view).toBe('the engine view');
    expect(() => later?.(options)).toThrow();
    expect(builds).toBe(1);
  });
});
