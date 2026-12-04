import { BunmaskaError } from '../../common/errors';
import { WEB_FRAME_EXECUTE_CHANNEL } from '../../common/wire-names';

/**
 * LIMITATIONS:
 *  - Zoom is WebKit's non-standard CSS `zoom` on the document element: layout
 *    zoom only, NOT native WKWebView magnification or WebKitGTK `zoom_level`.
 *  - `executeJavaScript` runs in the page world as Electron's does, by asking main
 *    (one IPC round trip), so it resolves only what `webContents.executeJavaScript` can.
 */

/** Minimal element surface webFrame touches (no DOM lib in this project). */
export type WebFrameElement = {
  textContent: string;
  readonly style: { zoom: string };
  setAttribute(name: string, value: string): void;
  appendChild(child: WebFrameElement): void;
  remove(): void;
};

/** Minimal `document` surface webFrame touches. */
export type WebFrameDocument = {
  readonly documentElement: WebFrameElement;
  readonly head?: WebFrameElement;
  createElement(tagName: string): WebFrameElement;
};

export type WebFrameScope = {
  readonly document?: WebFrameDocument;
};

export type WebFrame = {
  executeJavaScript(code: string): Promise<unknown>;
  insertCSS(css: string): string;
  removeInsertedCSS(key: string): void;
  setZoomFactor(factor: number): void;
  getZoomFactor(): number;
  setZoomLevel(level: number): void;
  getZoomLevel(): number;
};

/** Electron's zoom relation: a one-level step multiplies the factor by 1.2. */
const ZOOM_STEP = 1.2;

type ExecuteBridge = { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> };

const INVOKE_PREFIX = `Error invoking remote method '${WEB_FRAME_EXECUTE_CHANNEL}': `;

const resolveDocument = (override?: WebFrameDocument): WebFrameDocument | undefined =>
  override ?? (Reflect.get(globalThis, 'document') as WebFrameDocument | undefined);

/** Run `code` in the page world through main, rejecting with the page's error text. */
const executeInPage = async (code: string): Promise<unknown> => {
  const bridge = Reflect.get(globalThis, '__bunmaska') as ExecuteBridge | undefined;
  if (typeof bridge?.invoke !== 'function') {
    throw new BunmaskaError('webFrame.executeJavaScript is only available in the preload');
  }
  try {
    return await bridge.invoke(WEB_FRAME_EXECUTE_CHANNEL, code);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      message.startsWith(INVOKE_PREFIX) ? message.slice(INVOKE_PREFIX.length) : message,
    );
  }
};

/** Create `webFrame` over the current world's `document`, or `scope`'s. */
export const createWebFrame = (scope?: WebFrameScope): WebFrame => {
  const inserted = new Map<string, WebFrameElement>();
  let counter = 0;

  const getDocument = (): WebFrameDocument => {
    const doc = resolveDocument(scope?.document);
    if (doc === undefined) {
      throw new Error('webFrame: no document is available in the current renderer world');
    }
    return doc;
  };

  return {
    executeJavaScript(code) {
      return executeInPage(code);
    },

    insertCSS(css) {
      const doc = getDocument();
      const style = doc.createElement('style');
      style.textContent = css;
      const mount = doc.head ?? doc.documentElement;
      mount.appendChild(style);
      counter += 1;
      const key = `bunmaska-css-${counter}`;
      inserted.set(key, style);
      return key;
    },

    removeInsertedCSS(key) {
      const style = inserted.get(key);
      if (style === undefined) {
        return;
      }
      inserted.delete(key);
      style.remove();
    },

    setZoomFactor(factor) {
      // Match Electron: a zoom factor must be > 0.
      if (!Number.isFinite(factor) || factor <= 0) {
        return;
      }
      getDocument().documentElement.style.zoom = String(factor);
    },

    getZoomFactor() {
      const raw = getDocument().documentElement.style.zoom;
      const factor = Number.parseFloat(raw);
      return Number.isFinite(factor) && factor > 0 ? factor : 1;
    },

    setZoomLevel(level) {
      this.setZoomFactor(ZOOM_STEP ** level);
    },

    getZoomLevel() {
      return Math.log(this.getZoomFactor()) / Math.log(ZOOM_STEP);
    },
  };
};
