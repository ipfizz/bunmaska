import { describe, expect, test } from 'bun:test';
import type { NativeNavigationEvent } from '../../../../../src/main/platform/native';
import { CdpSession } from '../../../../../src/main/platform/cef/cef-devtools';
import { CefPage } from '../../../../../src/main/platform/cef/cef-page';

type Sent = {
  readonly id: number;
  readonly method: string;
  readonly params: Record<string, unknown>;
};

const MAIN = 'MAIN-FRAME';

/** A page over a fake DevTools channel that answers every call, as CEF's would. */
const harness = (options: { readonly preloadScript?: string } = {}) => {
  const sent: Sent[] = [];
  const answers: Record<string, unknown> = {
    'Page.getFrameTree': { frameTree: { frame: { id: MAIN, url: 'about:blank' } } },
  };
  const session = new CdpSession((json) => {
    const message = JSON.parse(json) as Sent;
    sent.push(message);
    queueMicrotask(() =>
      session.receive(JSON.stringify({ id: message.id, result: answers[message.method] ?? {} })),
    );
    return true;
  });
  const page = new CefPage(session, { width: 1, height: 1, title: '', show: false, ...options });
  const events: NativeNavigationEvent[] = [];
  page.onNavigation((event) => events.push(event));
  const fire = (method: string, params: Record<string, unknown>): void =>
    session.receive(JSON.stringify({ method, params }));
  const settled = async (): Promise<void> => {
    await page.call('Runtime.enable');
  };
  const methods = (): string[] => sent.map((message) => message.method);
  return { page, sent, events, fire, settled, methods };
};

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
    expect(dispatches[0]?.params['contextId']).toBe(5);
    expect(String(dispatches[0]?.params['expression'])).toContain('_dispatch');
  });
});
