import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { resetLogger, setLogSink } from '../../../../src/common/logger';
import { fileURLToPath } from 'node:url';
import { app, resetAppForTesting, setAppEnvironmentForTesting } from '../../../../src/main/api/app';
import { type IpcMainInvokeEvent, ipcMain } from '../../../../src/main/api/ipc-main';
import {
  decidePermissionRequest,
  resetSessionForTesting,
  session,
} from '../../../../src/main/api/session';
import {
  markWebContentsDestroyed,
  resetWebContentsIdsForTesting,
  WebContents,
} from '../../../../src/main/api/web-contents';
import { allowNavigation } from '../../../../src/main/api/web-contents-events';
import { setChildWindowOpenerForTesting } from '../../../../src/main/api/window-open';
import { decodeEnvelope, encodeEnvelope } from '../../../../src/main/ipc/ipc-protocol';
import { resetInertWarningsForTesting } from '../../../../src/main/member-shims';
import type {
  NativeNavigationEvent,
  NativePermissionRequest,
  NativeWebContents,
} from '../../../../src/main/platform/native';
import { appEnvironmentAt } from '../../../helpers/app-env';

const makeFakeNative = (): {
  native: NativeWebContents;
  sent: string[];
  execs: string[];
  loads: string[];
  zooms: number[];
  userAgents: string[];
  setURL: (url: string) => void;
  fireRenderer: (json: string) => void;
  fireNavigation: (event: NativeNavigationEvent) => void;
  fireWindowOpen: (url: string) => void;
  askWillNavigate: (url: string) => boolean | undefined;
} => {
  const sent: string[] = [];
  const execs: string[] = [];
  const loads: string[] = [];
  const zooms: number[] = [];
  const userAgents: string[] = [];
  let url = 'https://app.test/';
  let onEnvelope: ((json: string) => void) | undefined;
  let onNav: ((event: NativeNavigationEvent) => void) | undefined;
  let onWindowOpen: ((url: string) => void) | undefined;
  let onWillNavigate: ((url: string) => boolean) | undefined;
  const native: NativeWebContents = {
    loadURL: (next) => loads.push(next),
    loadHTML: () => undefined,
    getURL: () => url,
    getTitle: () => 'Fake Title',
    reload: () => undefined,
    reloadIgnoringCache: () => undefined,
    stop: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    canGoBack: () => false,
    canGoForward: () => false,
    executeJavaScript: (code) => {
      execs.push(code);
      return Promise.resolve(undefined);
    },
    printToPDF: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    capturePage: () => Promise.resolve(new Uint8Array(0)),
    openDevTools: () => undefined,
    closeDevTools: () => undefined,
    setZoomFactor: (factor) => zooms.push(factor),
    setUserAgent: (ua) => userAgents.push(ua),
    sendEnvelopeToRenderer: (json) => sent.push(json),
    onRendererEnvelope: (cb) => {
      onEnvelope = cb;
    },
    onNavigation: (cb) => {
      onNav = cb;
    },
    setWindowOpenHandler: (cb) => {
      onWindowOpen = cb;
    },
    onWillNavigate: (cb) => {
      onWillNavigate = cb;
    },
    sendInputEvent: () => undefined,
  };
  return {
    native,
    sent,
    execs,
    loads,
    zooms,
    userAgents,
    setURL: (next) => {
      url = next;
    },
    fireRenderer: (json) => onEnvelope?.(json),
    fireNavigation: (event) => onNav?.(event),
    fireWindowOpen: (url) => onWindowOpen?.(url),
    askWillNavigate: (url) => onWillNavigate?.(url),
  };
};

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const reset = (): void => {
  resetWebContentsIdsForTesting();
  ipcMain.removeAllListeners();
  ipcMain.removeHandler('add');
  ipcMain.removeHandler('boom');
};

beforeEach(reset);
afterEach(reset);

describe('WebContents.loadFile', () => {
  test('percent-encodes spaces and reserved characters in the file url', () => {
    const loaded: string[] = [];
    const { native } = makeFakeNative();
    const wc = new WebContents({ ...native, loadURL: (url: string) => loaded.push(url) });
    const path =
      process.platform === 'win32' ? 'C:\\My Apps\\page #1.html' : '/my apps/page #1.html';
    wc.loadFile(path);
    expect(loaded).toHaveLength(1);
    const url = loaded[0] as string;
    expect(url.startsWith('file://')).toBe(true);
    expect(url).toContain('page%20%231.html');
    expect(url).not.toContain(' ');
    expect(url).not.toContain('#');
  });

  test('resolves a relative path against app.getAppPath(), not the working directory', () => {
    const appPath = resolve('/opt/demo-app');
    setAppEnvironmentForTesting(app, appEnvironmentAt(appPath));
    try {
      const loaded: string[] = [];
      const { native } = makeFakeNative();
      const wc = new WebContents({ ...native, loadURL: (url: string) => loaded.push(url) });
      wc.loadFile('index.html');
      wc.loadFile('/$bunfs/root/pages/about.html');
      expect(loaded.map((url) => fileURLToPath(url))).toEqual([
        join(appPath, 'index.html'),
        join(appPath, 'pages', 'about.html'),
      ]);
    } finally {
      resetAppForTesting(app);
    }
  });

  test('appends hash and query options (Electron parity for hash-routed SPAs)', () => {
    const loaded: string[] = [];
    const { native } = makeFakeNative();
    const wc = new WebContents({ ...native, loadURL: (url: string) => loaded.push(url) });
    const path = process.platform === 'win32' ? 'C:\\app\\index.html' : '/app/index.html';
    wc.loadFile(path, { hash: '/settings', query: { tab: 'a b' } });
    const url = loaded[0] as string;
    expect(url).toContain('index.html');
    expect(url).toContain('?tab=a+b');
    expect(url.endsWith('#/settings')).toBe(true);
  });
});

describe('WebContents.sendInputEvent (validation before FFI)', () => {
  test('throws on an unrecognized event type instead of silently no-op', () => {
    const calls: unknown[] = [];
    const { native } = makeFakeNative();
    const wc = new WebContents({ ...native, sendInputEvent: (e) => calls.push(e) });
    expect(() => wc.sendInputEvent({ type: 'mousedown', x: 1, y: 1 } as never)).toThrow(/invalid/i);
    expect(() => wc.sendInputEvent({ type: 'mouseWheel', x: 1, y: 1 } as never)).toThrow(
      /invalid/i,
    );
    expect(calls).toHaveLength(0);
  });

  test('throws on non-finite mouse coordinates (no trusted click at 0,0)', () => {
    const calls: unknown[] = [];
    const { native } = makeFakeNative();
    const wc = new WebContents({ ...native, sendInputEvent: (e) => calls.push(e) });
    expect(() => wc.sendInputEvent({ type: 'mouseDown', x: Number.NaN, y: 10 })).toThrow(/finite/i);
    expect(() => wc.sendInputEvent({ type: 'mouseMove', x: 1, y: undefined as never })).toThrow(
      /finite/i,
    );
    expect(calls).toHaveLength(0);
  });

  test('throws on an empty keyboard keyCode', () => {
    const calls: unknown[] = [];
    const { native } = makeFakeNative();
    const wc = new WebContents({ ...native, sendInputEvent: (e) => calls.push(e) });
    expect(() => wc.sendInputEvent({ type: 'char', keyCode: '' })).toThrow(/keyCode/i);
    expect(calls).toHaveLength(0);
  });

  test('forwards a valid event to the native layer', () => {
    const calls: unknown[] = [];
    const { native } = makeFakeNative();
    const wc = new WebContents({ ...native, sendInputEvent: (e) => calls.push(e) });
    wc.sendInputEvent({ type: 'mouseDown', x: 3, y: 4, button: 'left' });
    wc.sendInputEvent({ type: 'char', keyCode: 'a' });
    expect(calls).toHaveLength(2);
  });
});

describe('WebContents.insertCSS / removeInsertedCSS', () => {
  /** A page that adopts stylesheets and runs every script the native view is handed. */
  const page = () => {
    class Sheet {
      css = '';
      replaceSync(text: string): void {
        this.css = text;
      }
    }
    const document = { adoptedStyleSheets: [] as Sheet[], querySelectorAll: () => [] };
    const { native } = makeFakeNative();
    const wc = new WebContents({
      ...native,
      executeJavaScript: async (code) =>
        new Function('document', 'CSSStyleSheet', `return ${code}`)(document, Sheet),
    });
    return { wc, css: () => document.adoptedStyleSheets.map((sheet) => sheet.css) };
  };

  test('insertCSS adopts a stylesheet with the css and resolves to a distinct key', async () => {
    const { wc, css } = page();
    const first = await wc.insertCSS('body { color: red; }');
    const second = await wc.insertCSS('p { margin: 0; }');
    expect(first).not.toBe(second);
    expect(css()).toEqual(['body { color: red; }', 'p { margin: 0; }']);
  });

  test('an ignored insertCSS cut off by a closing window is not an unhandled rejection', async () => {
    const { native } = makeFakeNative();
    const wc = new WebContents({
      ...native,
      executeJavaScript: () => new Promise(() => undefined),
    });
    void wc.insertCSS('a {}');
    void wc.removeInsertedCSS('k');
    markWebContentsDestroyed(wc);
    await flush();
  });

  test('removeInsertedCSS drops only the stylesheet with that key', async () => {
    const { wc, css } = page();
    const first = await wc.insertCSS('a {}');
    await wc.insertCSS('b {}');
    await wc.removeInsertedCSS(first);
    expect(css()).toEqual(['b {}']);
  });
});

describe('WebContents.setZoomFactor / getZoomFactor', () => {
  test('defaults to 1', () => {
    expect(new WebContents(makeFakeNative().native).getZoomFactor()).toBe(1);
  });

  test('setZoomFactor applies natively and updates getZoomFactor', () => {
    const { native, zooms } = makeFakeNative();
    const wc = new WebContents(native);
    wc.setZoomFactor(1.5);
    expect(zooms).toEqual([1.5]);
    expect(wc.getZoomFactor()).toBe(1.5);
  });

  test('setZoomFactor rejects a factor that is not a finite number above 0', () => {
    const { native, zooms } = makeFakeNative();
    const wc = new WebContents(native);
    for (const factor of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => wc.setZoomFactor(factor)).toThrow(
        "'zoomFactor' must be a double greater than 0.0",
      );
    }
    expect(zooms).toEqual([]);
    expect(wc.getZoomFactor()).toBe(1);
  });

  test('setZoomLevel applies factor 1.2**level; getZoomLevel inverts it', () => {
    const { native, zooms } = makeFakeNative();
    const wc = new WebContents(native);
    wc.setZoomLevel(1);
    expect(zooms[zooms.length - 1]).toBeCloseTo(1.2);
    expect(wc.getZoomFactor()).toBeCloseTo(1.2);
    expect(wc.getZoomLevel()).toBeCloseTo(1);
    wc.setZoomLevel(0);
    expect(wc.getZoomLevel()).toBeCloseTo(0);
  });
});

describe('WebContents.getTitle / isLoading / stop', () => {
  test('getTitle delegates to the native title', () => {
    expect(new WebContents(makeFakeNative().native).getTitle()).toBe('Fake Title');
  });

  test('isLoading tracks a navigation the page started, until it stops', () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    expect(wc.isLoading()).toBe(false);
    fireNavigation({ type: 'did-start-loading' });
    expect(wc.isLoading()).toBe(true);
    fireNavigation({ type: 'did-stop-loading' });
    expect(wc.isLoading()).toBe(false);
  });

  test('isLoading is true from the loadURL call, before the engine starts', () => {
    const wc = new WebContents(makeFakeNative().native);
    void wc.loadURL('https://app.test/next');
    expect(wc.isLoading()).toBe(true);
  });

  test('stop and reloadIgnoringCache do not throw', () => {
    const wc = new WebContents(makeFakeNative().native);
    expect(() => {
      wc.stop();
      wc.reloadIgnoringCache();
    }).not.toThrow();
  });
});

describe('WebContents.printToPDF', () => {
  test('resolves the native PDF bytes as a Buffer', async () => {
    const wc = new WebContents(makeFakeNative().native);
    const pdf = await wc.printToPDF();
    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect([...pdf]).toEqual([1, 2, 3]);
  });
});

describe('WebContents.capturePage', () => {
  test('resolves a NativeImage from the native PNG bytes', async () => {
    const wc = new WebContents(makeFakeNative().native);
    const image = await wc.capturePage();
    expect(typeof image.toPNG).toBe('function');
    expect(typeof image.isEmpty).toBe('function');
  });
});

describe('WebContents.devtools + isDestroyed', () => {
  test('toggleDevTools opens then closes; isDevToolsOpened tracks it', () => {
    const wc = new WebContents(makeFakeNative().native);
    expect(wc.isDevToolsOpened()).toBe(false);
    wc.toggleDevTools();
    expect(wc.isDevToolsOpened()).toBe(true);
    wc.toggleDevTools();
    expect(wc.isDevToolsOpened()).toBe(false);
  });

  test('isDestroyed flips once the window marks it destroyed', () => {
    const wc = new WebContents(makeFakeNative().native);
    expect(wc.isDestroyed()).toBe(false);
    markWebContentsDestroyed(wc);
    expect(wc.isDestroyed()).toBe(true);
  });
});

describe('WebContents after destroy', () => {
  test('methods throw Electron TypeError without reaching the native view', () => {
    const { native, sent } = makeFakeNative();
    const loaded: string[] = [];
    const wc = new WebContents({ ...native, loadURL: (url: string) => loaded.push(url) });
    markWebContentsDestroyed(wc);
    expect(() => wc.send('tick')).toThrow(new TypeError('Object has been destroyed'));
    expect(() => wc.loadURL('https://x.test/')).toThrow(TypeError);
    expect(sent).toEqual([]);
    expect(loaded).toEqual([]);
  });

  test('executeJavaScript rejects instead of throwing synchronously', async () => {
    const wc = new WebContents(makeFakeNative().native);
    markWebContentsDestroyed(wc);
    await expect(wc.executeJavaScript('1')).rejects.toThrow('Object has been destroyed');
  });

  test('an invoke reply that settles after destroy is dropped', async () => {
    const { native, sent, fireRenderer } = makeFakeNative();
    const wc = new WebContents(native);
    let finish: (value: number) => void = () => undefined;
    ipcMain.handle('add', () => new Promise<number>((resolve) => (finish = resolve)));
    fireRenderer(encodeEnvelope({ kind: 'invoke', id: 7, channel: 'add', args: [] }));
    await flush();
    markWebContentsDestroyed(wc);
    finish(1);
    await flush();
    expect(sent).toEqual([]);
  });

  test('a renderer envelope arriving after destroy is not dispatched', async () => {
    const { native, fireRenderer } = makeFakeNative();
    const wc = new WebContents(native);
    let calls = 0;
    ipcMain.on('late', () => {
      calls += 1;
    });
    markWebContentsDestroyed(wc);
    fireRenderer(encodeEnvelope({ kind: 'send', channel: 'late', args: [] }));
    await flush();
    expect(calls).toBe(0);
  });

  test('navigation events after destroy are not re-emitted', () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    let fired = 0;
    wc.on('did-navigate', () => {
      fired += 1;
    });
    markWebContentsDestroyed(wc);
    fireNavigation({ type: 'did-navigate' });
    expect(fired).toBe(0);
  });
});

describe('WebContents.setUserAgent / getUserAgent', () => {
  test("is the session's until set", () => {
    session.defaultSession.setUserAgent('Session/1.0');
    try {
      expect(new WebContents(makeFakeNative().native).getUserAgent()).toBe('Session/1.0');
    } finally {
      resetSessionForTesting(session.defaultSession);
    }
  });

  test('setUserAgent applies natively and updates getUserAgent', () => {
    const { native, userAgents } = makeFakeNative();
    const wc = new WebContents(native);
    wc.setUserAgent('Bunmaska/1.0 (test)');
    expect(userAgents).toEqual(['Bunmaska/1.0 (test)']);
    expect(wc.getUserAgent()).toBe('Bunmaska/1.0 (test)');
  });
});

describe('WebContents.send', () => {
  test('sends a send envelope to the renderer', () => {
    const { native, sent } = makeFakeNative();
    new WebContents(native).send('news', 'hi', 1);
    expect(decodeEnvelope(sent[0] ?? '')).toEqual({
      kind: 'send',
      channel: 'news',
      args: ['hi', 1],
    });
  });
});

describe('WebContents <-> ipcMain auto-wiring', () => {
  test('a renderer send envelope reaches an ipcMain listener with sender set', async () => {
    const { native, fireRenderer } = makeFakeNative();
    const wc = new WebContents(native);
    const calls: Array<{ sender: unknown; args: readonly unknown[] }> = [];
    ipcMain.on('greet', (event, ...args) => calls.push({ sender: event.sender, args }));

    fireRenderer(encodeEnvelope({ kind: 'send', channel: 'greet', args: ['yo'] }));
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(['yo']);
    expect(calls[0]?.sender).toBe(wc);
  });

  test('event.reply sends to the renderer the message came from', async () => {
    const { native, sent, fireRenderer } = makeFakeNative();
    new WebContents(native);
    ipcMain.on('ping', (event) => event.reply('pong', 1));

    fireRenderer(encodeEnvelope({ kind: 'send', channel: 'ping', args: [] }));
    await flush();

    expect(decodeEnvelope(sent[0] ?? '')).toEqual({ kind: 'send', channel: 'pong', args: [1] });
  });

  test('a renderer invoke is handled and a reply is sent back', async () => {
    const { native, sent, fireRenderer } = makeFakeNative();
    new WebContents(native);
    ipcMain.handle('add', (_event, a, b) => (a as number) + (b as number));

    fireRenderer(encodeEnvelope({ kind: 'invoke', id: 99, channel: 'add', args: [2, 3] }));
    await flush();

    expect(sent).toHaveLength(1);
    expect(decodeEnvelope(sent[0] ?? '')).toEqual({ kind: 'reply', id: 99, ok: true, result: 5 });
  });

  test('a throwing handler sends an error reply', async () => {
    const { native, sent, fireRenderer } = makeFakeNative();
    new WebContents(native);
    ipcMain.handle('boom', () => {
      throw new Error('nope');
    });

    fireRenderer(encodeEnvelope({ kind: 'invoke', id: 1, channel: 'boom', args: [] }));
    await flush();

    expect(decodeEnvelope(sent[0] ?? '')).toEqual({
      kind: 'reply',
      id: 1,
      ok: false,
      error: 'Error: nope',
    });
  });

  test('a handler result that cannot be serialized sends an error reply', async () => {
    const { native, sent, fireRenderer } = makeFakeNative();
    new WebContents(native);
    ipcMain.handle('add', () => ({ callback: () => 1 }));

    fireRenderer(encodeEnvelope({ kind: 'invoke', id: 3, channel: 'add', args: [] }));
    await flush();

    const reply = decodeEnvelope(sent[0] ?? '');
    expect(reply).toMatchObject({ kind: 'reply', id: 3, ok: false });
    expect(reply.kind === 'reply' && !reply.ok ? reply.error : '').toContain('function');
  });

  test('a native failure while replying is contained', async () => {
    const { native, fireRenderer } = makeFakeNative();
    new WebContents({
      ...native,
      sendEnvelopeToRenderer: () => {
        throw new Error('view gone');
      },
    });
    ipcMain.handle('add', () => 1);
    fireRenderer(encodeEnvelope({ kind: 'invoke', id: 4, channel: 'add', args: [] }));
    await flush();
  });

  test("the event carries Electron's type, ids and the frame the page stamped", async () => {
    const { native, fireRenderer } = makeFakeNative();
    const wc = new WebContents(native);
    let seen: IpcMainInvokeEvent | undefined;
    ipcMain.handle('add', (event) => {
      seen = event;
      return 1;
    });
    const frame = { url: 'https://app.test/page', origin: 'https://app.test' };
    fireRenderer(encodeEnvelope({ kind: 'invoke', id: 8, channel: 'add', args: [], frame }));
    await flush();
    expect(seen).toMatchObject({ type: 'frame', processId: wc.id, frameId: 1, sender: wc });
    expect(seen?.senderFrame).toMatchObject({
      ...frame,
      parent: null,
      processId: wc.id,
      routingId: 1,
    });
    expect(seen?.senderFrame?.top === seen?.senderFrame).toBe(true);
  });

  test("a message that names no frame has Electron's null senderFrame", async () => {
    const { native, fireRenderer } = makeFakeNative();
    new WebContents(native);
    const frames: unknown[] = [];
    ipcMain.on('greet', (event) => frames.push(event.senderFrame));
    fireRenderer(encodeEnvelope({ kind: 'send', channel: 'greet', args: [] }));
    await flush();
    expect(frames).toEqual([null]);
  });

  test('a malformed renderer envelope is dropped without throwing', async () => {
    const { native, sent, fireRenderer } = makeFakeNative();
    new WebContents(native);
    expect(() => fireRenderer('not json{')).not.toThrow();
    await flush();
    expect(sent).toHaveLength(0);
  });
});

describe('WebContents navigation events', () => {
  test('re-emits did-start-loading, did-finish-load, did-stop-loading', () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    const seen: string[] = [];
    for (const type of ['did-start-loading', 'did-finish-load', 'did-stop-loading'] as const) {
      wc.on(type, () => seen.push(type));
    }
    fireNavigation({ type: 'did-start-loading' });
    fireNavigation({ type: 'did-finish-load' });
    fireNavigation({ type: 'did-stop-loading' });
    expect(seen).toEqual(['did-start-loading', 'did-finish-load', 'did-stop-loading']);
  });

  test('did-navigate carries the current URL', () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents({ ...native, getURL: () => 'https://app.test/route' });
    let url: string | undefined;
    wc.on('did-navigate', (_event: unknown, navUrl: string) => {
      url = navUrl;
    });
    fireNavigation({ type: 'did-navigate' });
    expect(url).toBe('https://app.test/route');
  });

  test('re-emits dom-ready', () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    let fired = 0;
    wc.on('dom-ready', () => {
      fired += 1;
    });
    fireNavigation({ type: 'dom-ready' });
    expect(fired).toBe(1);
  });

  test('dom-ready fires only from the native event, not on did-navigate', () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    let fired = 0;
    wc.on('dom-ready', () => {
      fired += 1;
    });
    fireNavigation({ type: 'did-navigate' });
    expect(fired).toBe(0);
    fireNavigation({ type: 'dom-ready' });
    expect(fired).toBe(1);
  });

  test("page-title-updated carries the page's title, set by the page", () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    const seen: unknown[] = [];
    wc.on('page-title-updated', (_event: unknown, title: string, explicitSet: boolean) => {
      seen.push([title, explicitSet]);
    });
    fireNavigation({ type: 'page-title-updated', title: 'Docs' });
    fireNavigation({ type: 'page-title-updated', title: '' });
    expect(seen).toEqual([['Docs', true]]);
  });

  test("did-fail-load passes Electron's arguments: the URL that failed, main frame, ids", () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    let args: unknown[] = [];
    wc.on('did-fail-load', (_event: unknown, ...rest: unknown[]) => {
      args = rest;
    });
    fireNavigation({
      type: 'did-fail-load',
      errorCode: -105,
      errorDescription: 'NOT_FOUND',
      url: 'https://gone.test/',
    });
    expect(args).toEqual([-105, 'NOT_FOUND', 'https://gone.test/', true, wc.id, 1]);
  });

  test('did-fail-load falls back to the current URL when the engine names none', () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    let url: unknown;
    wc.on('did-fail-load', (_event: unknown, _code: number, _desc: string, failed: string) => {
      url = failed;
    });
    fireNavigation({ type: 'did-fail-load', errorCode: -2, errorDescription: '', url: '' });
    expect(url).toBe('https://app.test/');
  });
});

describe('WebContents will-navigate', () => {
  test("a listener gets Electron's arguments, and preventDefault keeps the page", () => {
    const { native, askWillNavigate } = makeFakeNative();
    const wc = new WebContents(native);
    type Details = { preventDefault(): void } & Record<string, unknown>;
    let seen: unknown[] = [];
    wc.on('will-navigate', (details: Details, ...rest: unknown[]) => {
      const { url, isSameDocument, isMainFrame, frame, initiator } = details;
      seen = [{ url, isSameDocument, isMainFrame, frame, initiator }, ...rest];
      details.preventDefault();
    });
    expect(askWillNavigate('https://evil.test/')).toBe(false);
    expect(seen).toEqual([
      {
        url: 'https://evil.test/',
        isSameDocument: false,
        isMainFrame: true,
        frame: null,
        initiator: null,
      },
      'https://evil.test/',
      false,
      true,
      wc.id,
      1,
    ]);
  });

  test('a navigation no listener prevents goes ahead', () => {
    const { native, askWillNavigate } = makeFakeNative();
    const wc = new WebContents(native);
    expect(askWillNavigate('https://elsewhere.test/')).toBe(true);
    wc.on('will-navigate', () => undefined);
    expect(askWillNavigate('https://elsewhere.test/')).toBe(true);
  });

  test("the current page's own URL, or a fragment of it, is not asked about", () => {
    const { native, askWillNavigate } = makeFakeNative();
    const wc = new WebContents(native);
    let asked = 0;
    wc.on('will-navigate', (event: { preventDefault(): void }) => {
      asked += 1;
      event.preventDefault();
    });
    expect([
      askWillNavigate('https://app.test/'),
      askWillNavigate('https://app.test/#top'),
    ]).toEqual([true, true]);
    expect(asked).toBe(0);
  });

  test('a throwing listener lets the navigation go ahead and is reported', () => {
    const { native } = makeFakeNative();
    const wc = new WebContents(native);
    wc.on('will-navigate', () => {
      throw new Error('listener bug');
    });
    const errors: unknown[] = [];
    expect(allowNavigation(wc, 'https://elsewhere.test/', (error) => errors.push(error))).toBe(
      true,
    );
    expect(errors).toMatchObject([{ message: 'listener bug' }]);
  });

  test("did-start-navigation names the URL with Electron's arguments", () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    let seen: unknown[] = [];
    wc.on('did-start-navigation', (event: { url: string }, ...rest: unknown[]) => {
      seen = [event.url, ...rest];
    });
    fireNavigation({ type: 'did-start-navigation', url: 'https://next.test/' });
    expect(seen).toEqual(['https://next.test/', 'https://next.test/', false, true, wc.id, 1]);
  });
});

describe('WebContents.setWindowOpenHandler', () => {
  test('invokes the handler with the requested url', () => {
    const { native, fireWindowOpen } = makeFakeNative();
    const wc = new WebContents(native);
    let seen: string | undefined;
    wc.setWindowOpenHandler(({ url }) => {
      seen = url;
      return { action: 'deny' };
    });
    fireWindowOpen('https://popup.test/path');
    expect(seen).toBe('https://popup.test/path');
  });

  test('allow opens a child window through the installed opener', () => {
    const { native, fireWindowOpen } = makeFakeNative();
    const wc = new WebContents(native);
    const opened: Array<{ url: string; width?: number }> = [];
    setChildWindowOpenerForTesting((url, options) => {
      opened.push(options?.width === undefined ? { url } : { url, width: options.width });
    });
    try {
      wc.setWindowOpenHandler(() => ({
        action: 'allow',
        overrideBrowserWindowOptions: { width: 640 },
      }));
      fireWindowOpen('https://child.test/');
      expect(opened).toEqual([{ url: 'https://child.test/', width: 640 }]);
    } finally {
      setChildWindowOpenerForTesting(undefined);
    }
  });
});

describe('WebContents.openDevTools', () => {
  test('delegates to the native view', () => {
    let opened = 0;
    const { native } = makeFakeNative();
    const wc = new WebContents({
      ...native,
      openDevTools: () => {
        opened += 1;
      },
    });
    wc.openDevTools();
    expect(opened).toBe(1);
  });
});

/** The engine's events for one successful main-frame load. */
const LOADED: readonly NativeNavigationEvent[] = [
  { type: 'did-start-loading' },
  { type: 'did-navigate' },
  { type: 'did-finish-load' },
  { type: 'did-stop-loading' },
];

const settled = async (promise: Promise<unknown>): Promise<string> => {
  const marker = Symbol('pending');
  try {
    const value = await Promise.race([promise, flush().then(() => marker)]);
    return value === marker ? 'pending' : 'resolved';
  } catch (error) {
    const { code, errno } = error as { code?: string; errno?: number };
    return `${code} ${errno}`;
  }
};

describe('WebContents.loadURL and loadFile promises', () => {
  test('resolve on the main frame finishing its load', async () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    const loaded = wc.loadURL('https://app.test/a');
    expect(await settled(loaded)).toBe('pending');
    for (const event of LOADED) {
      fireNavigation(event);
    }
    expect(await settled(loaded)).toBe('resolved');
  });

  test("reject with Electron's code, errno and url when the load fails", async () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    const loaded = wc.loadFile('/app/missing.html');
    fireNavigation({ type: 'did-start-loading' });
    fireNavigation({
      type: 'did-fail-load',
      errorCode: -6,
      errorDescription: 'not found',
      url: '',
    });
    const error = (await loaded.catch((e: unknown) => e)) as Error & { url: string };
    expect(error.message).toStartWith('ERR_FILE_NOT_FOUND (-6) loading ');
    expect(error.url).toEndWith('/app/missing.html');
  });

  test('a later load aborts the pending one with ERR_ABORTED and finishes itself', async () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    const first = wc.loadURL('https://app.test/first');
    fireNavigation({ type: 'did-start-loading' });
    const second = wc.loadURL('https://app.test/second');
    expect(await settled(first)).toBe('ERR_ABORTED -3');
    // The replaced navigation's abort and stop arrive before the new one starts.
    fireNavigation({
      type: 'did-fail-load',
      errorCode: -3,
      errorDescription: 'cancelled',
      url: '',
    });
    fireNavigation({ type: 'did-stop-loading' });
    expect(await settled(second)).toBe('pending');
    for (const event of LOADED) {
      fireNavigation(event);
    }
    expect(await settled(second)).toBe('resolved');
  });

  test('a finish that arrives before the load starts belongs to the replaced page', async () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    const loaded = wc.loadURL('https://app.test/next');
    fireNavigation({ type: 'did-finish-load' });
    expect(await settled(loaded)).toBe('pending');
  });

  test('stop() rejects the pending load with ERR_FAILED', async () => {
    const wc = new WebContents(makeFakeNative().native);
    const loaded = wc.loadURL('https://app.test/slow');
    wc.stop();
    expect(await settled(loaded)).toBe('ERR_FAILED -2');
    expect(wc.isLoading()).toBe(false);
  });

  test('an unparsable URL rejects with ERR_INVALID_URL and loads nothing', async () => {
    const { native, loads } = makeFakeNative();
    const loaded = new WebContents(native).loadURL('not a url');
    expect(await settled(loaded)).toBe('ERR_INVALID_URL -300');
    expect(loads).toEqual([]);
  });

  test('a fragment-only change resolves at once: WebKit reports no navigation for it', async () => {
    const { native, setURL, loads } = makeFakeNative();
    setURL('file:///app/index.html#/home');
    const loaded = new WebContents(native).loadURL('file:///app/index.html#/settings');
    expect(await settled(loaded)).toBe('resolved');
    expect(loads).toEqual(['file:///app/index.html#/settings']);
  });

  test('a scheme no one serves rejects with ERR_UNKNOWN_URL_SCHEME', async () => {
    const loaded = new WebContents(makeFakeNative().native).loadURL('mailto:someone@app.test');
    expect(await settled(loaded)).toBe('ERR_UNKNOWN_URL_SCHEME -302');
  });

  test('closing the window rejects the pending load with ERR_FAILED', async () => {
    const wc = new WebContents(makeFakeNative().native);
    const loaded = wc.loadURL('https://app.test/next');
    markWebContentsDestroyed(wc);
    expect(await settled(loaded)).toBe('ERR_FAILED -2');
  });

  test('an ignored failed load is not an unhandled rejection', async () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    void wc.loadURL('http://localhost:5173/');
    fireNavigation({
      type: 'did-fail-load',
      errorCode: -102,
      errorDescription: 'refused',
      url: '',
    });
    await flush();
  });
});

describe('WebContents.executeJavaScript timing', () => {
  test('waits for the load the app started to stop, then runs in the new page', async () => {
    const { native, execs, fireNavigation } = makeFakeNative();
    const wc = new WebContents(native);
    void wc.loadURL('https://app.test/next');
    const title = wc.executeJavaScript('document.title');
    await flush();
    expect(execs).toEqual([]);
    for (const event of LOADED) {
      fireNavigation(event);
    }
    await title;
    expect(execs).toEqual(['document.title']);
  });

  test('in a window that never loaded, waits for its first load', async () => {
    const { native, execs, setURL, fireNavigation } = makeFakeNative();
    setURL('');
    const wc = new WebContents(native);
    const result = wc.executeJavaScript('1');
    await flush();
    expect(execs).toEqual([]);
    setURL('https://app.test/');
    for (const event of LOADED) {
      fireNavigation(event);
    }
    await result;
    expect(execs).toEqual(['1']);
  });

  test('rejects when the page navigates away before the result arrives', async () => {
    const { native, fireNavigation } = makeFakeNative();
    const wc = new WebContents({
      ...native,
      executeJavaScript: () => new Promise(() => undefined),
    });
    const result = wc.executeJavaScript('new Promise(() => {})');
    await flush();
    fireNavigation({ type: 'did-start-loading' });
    fireNavigation({ type: 'did-navigate' });
    await expect(result).rejects.toThrow('navigated away');
  });

  test('rejects when the window closes, waiting or in flight', async () => {
    const { native, setURL } = makeFakeNative();
    setURL('');
    const wc = new WebContents({
      ...native,
      executeJavaScript: () => new Promise(() => undefined),
    });
    const waiting = wc.executeJavaScript('1');
    markWebContentsDestroyed(wc);
    await expect(waiting).rejects.toThrow('destroyed');
  });
});

describe('WebContents.executeJavaScript', () => {
  test('returns the native eval Promise resolving to the script result', async () => {
    const { native } = makeFakeNative();
    const wc = new WebContents({
      ...native,
      executeJavaScript: (code) => Promise.resolve(`evaluated:${code}`),
    });
    const promise = wc.executeJavaScript('1 + 1');
    expect(promise).toBeInstanceOf(Promise);
    expect(await promise).toBe('evaluated:1 + 1');
  });

  test('propagates a native eval rejection', async () => {
    const { native } = makeFakeNative();
    const wc = new WebContents({
      ...native,
      executeJavaScript: () => Promise.reject(new Error('boom')),
    });
    await expect(wc.executeJavaScript('throw 1')).rejects.toThrow('boom');
  });
});

describe('WebContents navigation', () => {
  test('delegates reload, goBack and goForward to the native view', () => {
    const calls: string[] = [];
    const native: NativeWebContents = {
      loadURL: () => undefined,
      loadHTML: () => undefined,
      getURL: () => '',
      getTitle: () => '',
      reload: () => calls.push('reload'),
      reloadIgnoringCache: () => calls.push('reloadIgnoringCache'),
      stop: () => calls.push('stop'),
      goBack: () => calls.push('goBack'),
      goForward: () => calls.push('goForward'),
      canGoBack: () => true,
      canGoForward: () => false,
      executeJavaScript: () => Promise.resolve(undefined),
      printToPDF: () => Promise.resolve(new Uint8Array(0)),
      capturePage: () => Promise.resolve(new Uint8Array(0)),
      openDevTools: () => undefined,
      closeDevTools: () => undefined,
      setZoomFactor: () => undefined,
      setUserAgent: () => undefined,
      sendEnvelopeToRenderer: () => undefined,
      onRendererEnvelope: () => undefined,
      onNavigation: () => undefined,
      onWillNavigate: () => undefined,
      setWindowOpenHandler: () => undefined,
      sendInputEvent: () => undefined,
    };
    const wc = new WebContents(native);
    wc.reload();
    wc.goBack();
    wc.goForward();
    expect(calls).toEqual(['reload', 'goBack', 'goForward']);
    expect(wc.canGoBack()).toBe(true);
    expect(wc.canGoForward()).toBe(false);
  });
});

describe('session permission handlers', () => {
  type Decide = (granted: boolean | undefined) => void;
  type Ask = (request: NativePermissionRequest, decide: Decide) => void;

  /** A web contents whose engine asks before granting a permission; returns that ask. */
  const contentsThatAsks = (): { contents: WebContents; ask: Ask } => {
    let ask: Ask | undefined;
    const contents = new WebContents({
      ...makeFakeNative().native,
      onPermissionRequest: (callback) => {
        ask = callback;
      },
    });
    return { contents, ask: (request, decide) => ask?.(request, decide) };
  };

  const camera: NativePermissionRequest = {
    permission: 'media',
    mediaTypes: ['video'],
    requestingUrl: 'https://example.com/call',
    isMainFrame: true,
  };

  afterEach(() => session.defaultSession.setPermissionRequestHandler(null));

  test('a web view whose engine never asks warns once that the handler goes unheard', () => {
    const records: string[] = [];
    setLogSink((record) => records.push(record.message));
    try {
      session.defaultSession.setPermissionRequestHandler(() => undefined);
      new WebContents(makeFakeNative().native);
      new WebContents(makeFakeNative().native);
      expect(
        records.filter((m) => m.startsWith('session.setPermissionRequestHandler()')),
      ).toHaveLength(1);
    } finally {
      resetLogger();
      resetInertWarningsForTesting();
    }
  });

  test("without a handler the engine keeps its own answer (WebKit's prompt)", () => {
    const decisions: (boolean | undefined)[] = [];
    contentsThatAsks().ask(camera, (granted) => decisions.push(granted));
    expect(decisions).toEqual([undefined]);
  });

  test("the handler decides, given the web contents, the permission and Electron's details", () => {
    const { contents, ask } = contentsThatAsks();
    const calls: unknown[][] = [];
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      calls.push([wc, permission, details]);
      callback(false);
    });
    const decisions: (boolean | undefined)[] = [];
    ask(camera, (granted) => decisions.push(granted));
    expect(decisions).toEqual([false]);
    expect(calls).toEqual([
      [
        contents,
        'media',
        { requestingUrl: 'https://example.com/call', isMainFrame: true, mediaTypes: ['video'] },
      ],
    ]);
  });

  test('a later answer still decides, once', () => {
    const { ask } = contentsThatAsks();
    let answer: ((granted: boolean) => void) | undefined;
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      answer = callback;
    });
    const decisions: (boolean | undefined)[] = [];
    ask(camera, (granted) => decisions.push(granted));
    answer?.(true);
    answer?.(false);
    expect(decisions).toEqual([true]);
  });

  test('a throwing handler denies, and its error is reported', () => {
    const { contents } = contentsThatAsks();
    session.defaultSession.setPermissionRequestHandler(() => {
      throw new Error('handler bug');
    });
    const decisions: (boolean | undefined)[] = [];
    const errors: unknown[] = [];
    decidePermissionRequest(
      contents,
      camera,
      (granted) => decisions.push(granted),
      (error) => errors.push(error),
    );
    expect(decisions).toEqual([false]);
    expect(errors).toMatchObject([{ message: 'handler bug' }]);
  });
});
