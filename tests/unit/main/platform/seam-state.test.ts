import { describe, expect, test } from 'bun:test';
import type { NativeNavigationEvent } from '../../../../src/main/platform/native';
import {
  AppNavigations,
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
