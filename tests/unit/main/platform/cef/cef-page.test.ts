import { describe, expect, test } from 'bun:test';
import type { NativeNavigationEvent } from '../../../../../src/main/platform/native';
import { CdpSession } from '../../../../../src/main/platform/cef/cef-devtools';
import { CefPage } from '../../../../../src/main/platform/cef/cef-page';
import { settled } from '../../../../helpers/settled';

type Sent = {
  readonly id: number;
  readonly method: string;
  readonly params: Record<string, unknown>;
};

const MAIN = 'MAIN-FRAME';

/** A page over a fake DevTools channel that answers every call, as CEF's would. */
const harness = (
  options: {
    readonly preloadScript?: string;
    readonly boot?: boolean;
    readonly popup?: boolean;
    readonly answers?: Record<string, unknown>;
    /** Leave Page.getFrameTree unanswered until `answerFrameTree()`. */
    readonly holdFrameTree?: boolean;
    readonly sandbox?: boolean;
    readonly frame?: boolean;
    readonly startDrag?: () => void;
  } = {},
) => {
  const sent: Sent[] = [];
  let answerFrameTree = (): void => undefined;
  const answers: Record<string, unknown> = {
    'Page.getFrameTree': { frameTree: { frame: { id: MAIN, url: 'about:blank' } } },
    ...options.answers,
  };
  const session = new CdpSession((json) => {
    const message = JSON.parse(json) as Sent;
    sent.push(message);
    const answer = (): void =>
      session.receive(JSON.stringify({ id: message.id, result: answers[message.method] ?? {} }));
    if (options.holdFrameTree === true && message.method === 'Page.getFrameTree') {
      answerFrameTree = answer;
    } else {
      queueMicrotask(answer);
    }
    return true;
  });
  const page = new CefPage(
    session,
    {
      width: 1,
      height: 1,
      title: '',
      show: false,
      ...(options.preloadScript !== undefined ? { preloadScript: options.preloadScript } : {}),
      ...(options.sandbox !== undefined ? { sandbox: options.sandbox } : {}),
      ...(options.frame !== undefined ? { frame: options.frame } : {}),
    },
    {
      popup: options.popup === true,
      ...(options.startDrag !== undefined ? { startDrag: options.startDrag } : {}),
    },
  );
  if (options.boot !== false) {
    page.boot();
  }
  const events: NativeNavigationEvent[] = [];
  page.onNavigation((event) => events.push(event));
  const fire = (method: string, params: Record<string, unknown>): void =>
    session.receive(JSON.stringify({ method, params }));
  /** Every call sent so far has been answered. */
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
  const methods = (): string[] => sent.map((message) => message.method);
  return { page, sent, events, fire, settled, methods, answerFrameTree: () => answerFrameTree() };
};

/** The sources the page registered to run at every document start, in order. */
const registeredSources = (sent: readonly Sent[]): string[] =>
  sent
    .filter((message) => message.method === 'Page.addScriptToEvaluateOnNewDocument')
    .map((message) => String(message.params['source']));

const bridgeContext = (id: number, frameId: string) => ({
  context: { id, uniqueId: `unique-${id}`, name: 'BunmaskaPreload', auxData: { frameId } },
});

describe('CefPage', () => {
  test("getURL follows the main frame's same-document navigations, never an iframe's", async () => {
    const { page, fire, settled } = harness();
    page.loadURL('file:///app/index.html');
    await settled();
    fire('Page.frameNavigated', { frame: { id: MAIN, url: 'file:///app/index.html' } });
    fire('Page.navigatedWithinDocument', {
      frameId: MAIN,
      url: 'file:///app/index.html#/settings',
    });
    fire('Page.navigatedWithinDocument', { frameId: 'CHILD', url: 'https://ads.example/#x' });
    expect(page.getURL()).toBe('file:///app/index.html#/settings');
  });

  test("IPC comes only from the main frame's bridge, never an iframe's or another binding", async () => {
    const { page, fire, settled } = harness();
    const received: string[] = [];
    page.onRendererEnvelope((json) => received.push(json));
    await settled();
    fire('Runtime.executionContextCreated', bridgeContext(5, MAIN));
    fire('Runtime.executionContextCreated', bridgeContext(6, 'CHILD'));
    fire('Runtime.bindingCalled', { name: '__bunmaskaPost', executionContextId: 6, payload: 'a' });
    fire('Runtime.bindingCalled', { name: 'other', executionContextId: 5, payload: 'b' });
    fire('Runtime.bindingCalled', { name: '__bunmaskaPost', executionContextId: 5, payload: 'c' });
    expect(received).toEqual(['c']);
  });

  test("main's sends wait for the bridge and go to the main frame's bridge context", async () => {
    const { page, fire, settled, sent } = harness();
    await settled();
    page.sendEnvelopeToRenderer('{"kind":"send"}');
    await settled();
    expect(sent.filter((m) => m.method === 'Runtime.evaluate')).toEqual([]);
    fire('Runtime.executionContextCreated', bridgeContext(6, 'CHILD'));
    fire('Runtime.executionContextCreated', bridgeContext(5, MAIN));
    await settled();
    const dispatches = sent.filter((m) => m.method === 'Runtime.evaluate');
    expect(dispatches.length).toBe(1);
    // A numeric id is a per-renderer counter, so after a process swap it can name another context.
    expect(dispatches[0]?.params['uniqueContextId']).toBe('unique-5');
    expect(dispatches[0]?.params['contextId']).toBeUndefined();
    expect(String(dispatches[0]?.params['expression'])).toContain('_dispatch');
  });

  test('reports nothing from the bootstrap about:blank and navigates only once it has loaded', async () => {
    const { page, events, methods, settled } = harness({ boot: false });
    page.loadURL('file:///app/index.html');
    page.titleChanged('about:blank');
    await settled();
    expect(methods()).toEqual([]);
    page.boot();
    await settled();
    expect(methods().at(-1)).toBe('Page.navigate');
    expect(methods()).toContain('Page.addScriptToEvaluateOnNewDocument');
    expect(events).toEqual([]);
    expect(page.getTitle()).toBe('');
  });

  test("the app's first page drops the bootstrap entry once loaded, before awaiting code runs", async () => {
    const { page, fire, methods, settled } = harness();
    const resets = (): number =>
      methods().filter((m) => m === 'Page.resetNavigationHistory').length;
    page.loadURL('file:///app/a.html');
    await settled();
    // The browser may not have the entry yet when the renderer reports the commit.
    fire('Page.frameNavigated', { frame: { id: MAIN, url: 'file:///app/a.html' } });
    await settled();
    expect(resets()).toBe(0);
    const loaded = new Promise<void>((resolve) =>
      page.onNavigation((event) => {
        if (event.type === 'did-finish-load') {
          resolve();
        }
      }),
    );
    fire('Page.loadEventFired', {});
    await loaded;
    expect(resets()).toBe(1);
    fire('Page.frameNavigated', { frame: { id: MAIN, url: 'file:///app/b.html' } });
    fire('Page.loadEventFired', {});
    await settled();
    expect(resets()).toBe(1);
  });

  test('a popup has no bootstrap entry to drop', async () => {
    const { fire, methods, settled } = harness({ popup: true });
    await settled();
    fire('Page.frameNavigated', { frame: { id: MAIN, url: 'https://idp.example/login' } });
    fire('Page.loadEventFired', {});
    await settled();
    expect(methods()).not.toContain('Page.resetNavigationHistory');
  });

  test("CEF's late title for the bootstrap is dropped; the app's page reports its own", async () => {
    const { page, events, fire, settled } = harness();
    page.titleChanged('about:blank');
    page.loadURL('file:///app/a.html');
    await settled();
    fire('Page.frameNavigated', { frame: { id: MAIN, url: 'file:///app/a.html' } });
    page.titleChanged('A');
    expect(events.filter((e) => e.type === 'page-title-updated')).toEqual([
      { type: 'page-title-updated', title: 'A' },
    ]);
    expect(page.getTitle()).toBe('A');
  });

  test("a load that fails before the app's page commits is still reported", async () => {
    const { page, events, settled } = harness();
    page.loadURL('http://127.0.0.1:1/');
    await settled();
    page.loadFailed(-102, 'net::ERR_CONNECTION_REFUSED', 'http://127.0.0.1:1/');
    expect(events).toEqual([
      {
        type: 'did-fail-load',
        errorCode: -102,
        errorDescription: 'net::ERR_CONNECTION_REFUSED',
        url: 'http://127.0.0.1:1/',
      },
    ]);
  });

  test('no document script runs in a sub-frame, where Electron never runs the preload', async () => {
    const { sent, settled } = harness({ preloadScript: 'globalThis.preloadRan = true;' });
    await settled();
    const sources = registeredSources(sent);
    expect(sources.length).toBeGreaterThan(2);
    const untouchable = new Proxy(
      {},
      {
        get: (_target, key) => {
          throw new Error(`a sub-frame script touched ${String(key)}`);
        },
      },
    );
    const subFrame = { top: {} };
    for (const source of sources) {
      new Function('window', 'globalThis', 'document', source)(subFrame, untouchable, untouchable);
    }
  });

  test("the user preload runs in the top frame, and its syntax error cannot take the bridge's scripts down", async () => {
    const broken = harness({ preloadScript: 'globalThis.preloadRan = (' });
    await broken.settled();
    const unparsable = registeredSources(broken.sent).filter((source) => {
      try {
        new Function(source);
        return false;
      } catch {
        return true;
      }
    });
    expect(unparsable.length).toBe(1);
    expect(unparsable[0]).toContain('preloadRan');
    const working = harness({ preloadScript: 'globalThis.preloadRan = true;' });
    await working.settled();
    const preload = registeredSources(working.sent).find((s) => s.includes('preloadRan'));
    const top: { top?: unknown } = {};
    top.top = top;
    const world: Record<string, unknown> = {};
    new Function('window', 'globalThis', String(preload))(top, world);
    expect(world['preloadRan']).toBe(true);
  });

  test("the page's window.close() asks main each time, through the main frame's bridge", async () => {
    const { page, sent, fire, settled } = harness();
    let asked = 0;
    page.onCloseRequest(() => {
      asked += 1;
    });
    await settled();
    const registered = sent.filter((m) => m.method === 'Page.addScriptToEvaluateOnNewDocument');
    const isolated = registered.filter((m) => m.params['worldName'] !== undefined);
    const pageWorld = registered.filter((m) => m.params['worldName'] === undefined);
    // One document, two worlds: the page's close() reaches the isolated world through a DOM event.
    const document = new EventTarget();
    const posted: string[] = [];
    const isolatedWindow: Record<string, unknown> = {
      __bunmaskaClose: (payload: string) => posted.push(payload),
    };
    isolatedWindow['top'] = isolatedWindow;
    for (const script of isolated) {
      if (String(script.params['source']).includes('__bunmaskaClose')) {
        new Function('window', 'globalThis', 'document', String(script.params['source']))(
          isolatedWindow,
          isolatedWindow,
          document,
        );
      }
    }
    const pageWindow: Record<string, unknown> = {};
    pageWindow['top'] = pageWindow;
    for (const script of pageWorld) {
      if (String(script.params['source']).includes('close')) {
        new Function('window', 'globalThis', 'document', String(script.params['source']))(
          pageWindow,
          pageWindow,
          document,
        );
      }
    }
    (pageWindow['close'] as () => void)();
    (pageWindow['close'] as () => void)();
    expect(posted.length).toBe(2);
    fire('Runtime.executionContextCreated', bridgeContext(5, MAIN));
    fire('Runtime.executionContextCreated', bridgeContext(6, 'CHILD'));
    fire('Runtime.bindingCalled', { name: '__bunmaskaClose', executionContextId: 6, payload: '' });
    expect(asked).toBe(0);
    fire('Runtime.bindingCalled', { name: '__bunmaskaClose', executionContextId: 5, payload: '' });
    fire('Runtime.bindingCalled', { name: '__bunmaskaClose', executionContextId: 5, payload: '' });
    expect(asked).toBe(2);
  });

  test("a frameless page's press on a drag region starts the window drag, from the main frame only", async () => {
    let drags = 0;
    const { sent, fire, settled } = harness({
      frame: false,
      startDrag: () => {
        drags += 1;
      },
    });
    await settled();
    const bindings = sent.filter((m) => m.method === 'Runtime.addBinding');
    expect(bindings.map((m) => m.params['name'])).toContain('__bunmaskaWindow');
    expect(
      registeredSources(sent).some(
        (s) => s.includes("'mousedown'") && s.includes('bunmaskaWindow'),
      ),
    ).toBe(true);
    // The isolated world's shim hands the drag script's report to the window binding.
    const reported: string[] = [];
    const isolated: Record<string, unknown> = {
      __bunmaskaWindow: (json: string) => reported.push(json),
    };
    isolated['top'] = isolated;
    const shim = registeredSources(sent).find((s) => s.includes('messageHandlers:'));
    new Function('window', 'globalThis', String(shim))(isolated, isolated);
    const handlers = (
      isolated['webkit'] as { messageHandlers: Record<string, { postMessage(s: string): void }> }
    ).messageHandlers;
    handlers['bunmaskaWindow']?.postMessage('{"op":"drag"}');
    expect(reported).toEqual(['{"op":"drag"}']);
    fire('Runtime.executionContextCreated', bridgeContext(5, MAIN));
    fire('Runtime.executionContextCreated', bridgeContext(6, 'CHILD'));
    fire('Runtime.bindingCalled', {
      name: '__bunmaskaWindow',
      executionContextId: 6,
      payload: '{"op":"drag"}',
    });
    fire('Runtime.bindingCalled', {
      name: '__bunmaskaWindow',
      executionContextId: 5,
      payload: '{"op":"resize","edge":"n"}',
    });
    expect(drags).toBe(0);
    fire('Runtime.bindingCalled', {
      name: '__bunmaskaWindow',
      executionContextId: 5,
      payload: '{"op":"drag"}',
    });
    expect(drags).toBe(1);
  });

  test('a bridge context destroyed by its unique id holds the sends after it', async () => {
    const { page, fire, settled, sent } = harness();
    await settled();
    fire('Runtime.executionContextCreated', bridgeContext(5, MAIN));
    fire('Runtime.executionContextDestroyed', {
      executionContextId: 99,
      executionContextUniqueId: 'unique-5',
    });
    page.sendEnvelopeToRenderer('{"kind":"send"}');
    await settled();
    expect(sent.filter((m) => m.method === 'Runtime.evaluate')).toEqual([]);
  });

  test('executeJavaScript copies a result as JSON would, and rejects a BigInt as WebKit does', async () => {
    const run = (result: Record<string, unknown>): Promise<unknown> =>
      harness({ answers: { 'Runtime.evaluate': { result } } }).page.evaluate('x');
    expect(await run({ type: 'number', value: 42 })).toBe(42);
    expect(await run({ type: 'number', unserializableValue: 'NaN' })).toBeNull();
    expect(await run({ type: 'number', unserializableValue: '-Infinity' })).toBeNull();
    expect(Object.is(await run({ type: 'number', unserializableValue: '-0' }), 0)).toBe(true);
    expect(await run({ type: 'undefined' })).toBeUndefined();
    expect(await settled(run({ type: 'bigint', unserializableValue: '1n' }))).toThrow(
      'result is not JSON-serializable',
    );
  });

  test("a popup's bridge made before its main frame is named still carries the first IPC", async () => {
    const { page, fire, settled, answerFrameTree } = harness({ popup: true, holdFrameTree: true });
    const received: string[] = [];
    page.onRendererEnvelope((json) => received.push(json));
    await settled();
    // Its scripts run at once in the window it inherits, before the frame tree arrives.
    fire('Runtime.executionContextCreated', bridgeContext(7, 'CHILD'));
    fire('Runtime.executionContextCreated', bridgeContext(5, MAIN));
    fire('Runtime.bindingCalled', { name: '__bunmaskaPost', executionContextId: 7, payload: 'a' });
    fire('Runtime.bindingCalled', { name: '__bunmaskaPost', executionContextId: 5, payload: 'b' });
    expect(received).toEqual([]);
    answerFrameTree();
    await settled();
    expect(received).toEqual(['b']);
  });

  test('a popup that committed before its session armed reads its URL from the frame tree', async () => {
    const { page, settled } = harness({
      popup: true,
      answers: {
        'Page.getFrameTree': { frameTree: { frame: { id: MAIN, url: 'http://h/popup' } } },
      },
    });
    await settled();
    expect(page.getURL()).toBe('http://h/popup');
  });

  test('the app loads remote http(s) pages only with the sandbox off, and loopback ones always', async () => {
    const { page, events, methods, settled } = harness();
    page.loadURL('https://example.com/');
    page.loadURL('http://localhost:5173/');
    page.loadURL('http://127.0.0.1:8080/');
    await settled();
    expect(methods().filter((m) => m === 'Page.navigate').length).toBe(2);
    expect(events).toEqual([
      expect.objectContaining({
        type: 'did-fail-load',
        errorCode: -20,
        url: 'https://example.com/',
      }),
    ]);
    const unsandboxed = harness({ sandbox: false });
    unsandboxed.page.loadURL('https://example.com/');
    await unsandboxed.settled();
    expect(unsandboxed.methods()).toContain('Page.navigate');
  });

  test("the page's own remote navigations, iframes and redirects are refused the same way", () => {
    const { page } = harness();
    const LINK = 0;
    expect(page.allowsNavigation('https://evil.example/', false, LINK, false)).toBe(false);
    expect(page.allowsNavigation('http://[::1]:3000/frame', false, LINK, false)).toBe(true);
    expect(page.allowsNavigation('https://evil.example/', true, LINK, true)).toBe(false);
    expect(
      harness({ sandbox: false }).page.allowsNavigation('https://a.example/', false, 0, false),
    ).toBe(true);
  });
});
