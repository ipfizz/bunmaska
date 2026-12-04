import { describe, expect, test } from 'bun:test';
import { WEB_FRAME_EXECUTE_CHANNEL } from '../../../src/common/wire-names';
import {
  createWebFrame,
  type WebFrameDocument,
  type WebFrameElement,
} from '../../../src/renderer/api/web-frame';
import { settled } from '../../helpers/settled';

/** A fake element capturing the bits webFrame touches. */
class MockElement implements WebFrameElement {
  textContent = '';
  readonly style: { zoom: string } = { zoom: '' };
  readonly attributes = new Map<string, string>();
  parent: MockElement | undefined;

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  appendChild(child: MockElement): void {
    child.parent = this;
    this.children.push(child);
  }

  remove(): void {
    const siblings = this.parent?.children ?? [];
    siblings.splice(siblings.indexOf(this), 1);
    this.parent = undefined;
  }

  readonly children: MockElement[] = [];
}

/** A minimal `document` with a head and a documentElement carrying style.zoom. */
class MockDocument implements WebFrameDocument {
  readonly documentElement = new MockElement();
  readonly head = new MockElement();
  readonly created: MockElement[] = [];

  createElement(tagName: string): MockElement {
    const element = new MockElement();
    element.setAttribute('__tag', tagName);
    this.created.push(element);
    return element;
  }
}

const makeWebFrame = (doc: MockDocument = new MockDocument()) => createWebFrame({ document: doc });

describe('webFrame.executeJavaScript', () => {
  const withBridge = async (
    invoke: (...args: unknown[]) => Promise<unknown>,
    run: () => Promise<void>,
  ): Promise<void> => {
    Reflect.set(globalThis, '__bunmaska', { invoke });
    try {
      await run();
    } finally {
      Reflect.deleteProperty(globalThis, '__bunmaska');
    }
  };

  test('asks main to run the code in the page world, never evaluating it in the preload', async () => {
    const invoked: unknown[][] = [];
    await withBridge(
      (...args) => {
        invoked.push(args);
        return Promise.resolve(2);
      },
      async () => {
        expect(await makeWebFrame().executeJavaScript('globalThis.leaked = 1; 1 + 1')).toBe(2);
      },
    );
    expect(invoked).toEqual([[WEB_FRAME_EXECUTE_CHANNEL, 'globalThis.leaked = 1; 1 + 1']]);
    expect(Reflect.get(globalThis, 'leaked')).toBeUndefined();
  });

  test("rejects with the page's error, without the invoke wrapper's prefix", async () => {
    const wrapped = `Error invoking remote method '${WEB_FRAME_EXECUTE_CHANNEL}': Error: x`;
    await withBridge(
      () => Promise.reject(new Error(wrapped)),
      async () => {
        expect(await settled(makeWebFrame().executeJavaScript('throw new Error("x")'))).toThrow(
          /^Error: x$/,
        );
      },
    );
  });
});

describe('webFrame.insertCSS / removeInsertedCSS', () => {
  test('returns a key and appends a style element carrying the css', () => {
    const doc = new MockDocument();
    const frame = makeWebFrame(doc);
    const key = frame.insertCSS('body { color: red; }');
    expect(typeof key).toBe('string');
    expect(key.length).toBeGreaterThan(0);
    const style = doc.head.children[0];
    expect(style).toBeDefined();
    expect(style?.attributes.get('__tag')).toBe('style');
    expect(style?.textContent).toBe('body { color: red; }');
  });

  test('removeInsertedCSS removes the previously inserted style element', () => {
    const doc = new MockDocument();
    const frame = makeWebFrame(doc);
    const key = frame.insertCSS('a {}');
    expect(doc.head.children.length).toBe(1);
    frame.removeInsertedCSS(key);
    expect(doc.head.children.length).toBe(0);
  });

  test('removeInsertedCSS removes a style inserted before <head> existed', () => {
    const doc = new MockDocument();
    const early: WebFrameDocument & { head?: MockElement } = {
      documentElement: doc.documentElement,
      createElement: doc.createElement.bind(doc),
    };
    const frame = createWebFrame({ document: early });
    const key = frame.insertCSS('a {}');
    early.head = doc.head;
    frame.removeInsertedCSS(key);
    expect(doc.documentElement.children).toEqual([]);
  });

  test('removeInsertedCSS with an unknown key is a no-op', () => {
    const doc = new MockDocument();
    const frame = makeWebFrame(doc);
    frame.insertCSS('a {}');
    expect(() => frame.removeInsertedCSS('nope')).not.toThrow();
    expect(doc.head.children.length).toBe(1);
  });

  test('two inserts get distinct keys', () => {
    const frame = makeWebFrame();
    const k1 = frame.insertCSS('a {}');
    const k2 = frame.insertCSS('b {}');
    expect(k1).not.toBe(k2);
  });

  test('falls back to documentElement when there is no head', () => {
    const doc = new MockDocument() as MockDocument & { head?: MockElement };
    const headless = {
      documentElement: doc.documentElement,
      createElement: doc.createElement.bind(doc),
    };
    const frame = createWebFrame({ document: headless });
    frame.insertCSS('a {}');
    expect(doc.documentElement.children.length).toBe(1);
  });
});

describe('webFrame zoom factor', () => {
  test('getZoomFactor returns 1 by default', () => {
    expect(makeWebFrame().getZoomFactor()).toBe(1);
  });

  test('setZoomFactor sets documentElement.style.zoom and getZoomFactor reads it back', () => {
    const doc = new MockDocument();
    const frame = makeWebFrame(doc);
    frame.setZoomFactor(2);
    expect(doc.documentElement.style.zoom).toBe('2');
    expect(frame.getZoomFactor()).toBe(2);
  });

  test('ignores a zoom factor of 0 (keeps the current factor)', () => {
    const frame = makeWebFrame();
    frame.setZoomFactor(1.5);
    frame.setZoomFactor(0);
    expect(frame.getZoomFactor()).toBe(1.5);
  });

  test('ignores a negative zoom factor', () => {
    const frame = makeWebFrame();
    frame.setZoomFactor(1.5);
    frame.setZoomFactor(-3);
    expect(frame.getZoomFactor()).toBe(1.5);
  });

  test('ignores a non-finite zoom factor', () => {
    const frame = makeWebFrame();
    frame.setZoomFactor(1.5);
    frame.setZoomFactor(Number.NaN);
    expect(frame.getZoomFactor()).toBe(1.5);
  });
});

describe('webFrame zoom level', () => {
  test('getZoomLevel returns 0 by default', () => {
    expect(makeWebFrame().getZoomLevel()).toBe(0);
  });

  test('setZoomLevel(1) gives a zoom factor of ~1.2', () => {
    const frame = makeWebFrame();
    frame.setZoomLevel(1);
    expect(frame.getZoomFactor()).toBeCloseTo(1.2, 5);
  });

  test('setZoomFactor(1.44) gives a zoom level of ~2', () => {
    const frame = makeWebFrame();
    frame.setZoomFactor(1.44);
    expect(frame.getZoomLevel()).toBeCloseTo(2, 5);
  });

  test('zoom level round-trips through setZoomLevel/getZoomLevel', () => {
    const frame = makeWebFrame();
    frame.setZoomLevel(-2.5);
    expect(frame.getZoomLevel()).toBeCloseTo(-2.5, 5);
  });
});
