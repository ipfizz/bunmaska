import { describe, expect, test } from 'bun:test';
import { decodeEnvelope, encodeEnvelope } from '../../../src/main/ipc/ipc-protocol';
import { IPC_HANDLER_NAME } from '../../../src/common/wire-names';
import { generatePreloadBootstrap } from '../../../src/renderer/preload-bootstrap';
import { settled } from '../../helpers/settled';

type Listener = (...args: unknown[]) => void;

type Bridge = {
  send: (channel: string, ...args: unknown[]) => void;
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  on: (channel: string, listener: Listener) => void;
  once: (channel: string, listener: Listener) => void;
  removeListener: (channel: string, listener: Listener) => void;
  removeAllListeners: (channel?: string) => void;
  _dispatch: (raw: string) => void;
};

const sendEnvelope = (channel: string, args: unknown[] = []): string =>
  JSON.stringify({ kind: 'send', channel, args });

const evalBootstrap = (): {
  bridge: Bridge;
  posted: string[];
  scope: Record<string, unknown>;
} => {
  const posted: string[] = [];
  const scope: Record<string, unknown> = {};
  scope['webkit'] = {
    messageHandlers: { [IPC_HANDLER_NAME]: { postMessage: (msg: string) => posted.push(msg) } },
  };
  const fn = new Function('globalThis', generatePreloadBootstrap());
  fn(scope);
  return { bridge: scope['__bunmaska'] as Bridge, posted, scope };
};

describe('__bunmaska.send', () => {
  test('posts a send envelope through the message handler', () => {
    const { bridge, posted } = evalBootstrap();
    bridge.send('ping', 1, 'two');
    expect(JSON.parse(posted[0] ?? '')).toEqual({
      kind: 'send',
      channel: 'ping',
      args: [1, 'two'],
    });
  });
});

describe("the sender's frame", () => {
  test('every message carries the location of the page that sent it, read as it sends', () => {
    const { bridge, posted, scope } = evalBootstrap();
    scope['location'] = { href: 'https://app.test/a', origin: 'https://app.test' };
    bridge.send('ping');
    scope['location'] = { href: 'https://app.test/b#x', origin: 'https://app.test' };
    void bridge.invoke('who');
    expect(posted.map((raw) => decodeEnvelope(raw))).toMatchObject([
      { kind: 'send', frame: { url: 'https://app.test/a', origin: 'https://app.test' } },
      { kind: 'invoke', frame: { url: 'https://app.test/b#x', origin: 'https://app.test' } },
    ]);
  });
});

describe('__bunmaska.invoke', () => {
  test('posts an invoke envelope with a numeric id and returns a promise', () => {
    const { bridge, posted } = evalBootstrap();
    const promise = bridge.invoke('compute', 41);
    expect(promise).toBeInstanceOf(Promise);
    const env = JSON.parse(posted[0] ?? '');
    expect(env.kind).toBe('invoke');
    expect(env.channel).toBe('compute');
    expect(env.args).toEqual([41]);
    expect(typeof env.id).toBe('number');
  });

  test('resolves on a matching ok reply', async () => {
    const { bridge, posted } = evalBootstrap();
    const promise = bridge.invoke('compute', 41);
    const id = JSON.parse(posted[0] ?? '').id as number;
    bridge._dispatch(JSON.stringify({ kind: 'reply', id, ok: true, result: 42 }));
    expect(await promise).toBe(42);
  });

  test("rejects with Electron's message, naming the channel", async () => {
    const { bridge, posted } = evalBootstrap();
    const promise = bridge.invoke('compute', 41);
    const id = JSON.parse(posted[0] ?? '').id as number;
    bridge._dispatch(JSON.stringify({ kind: 'reply', id, ok: false, error: 'Error: nope' }));
    expect(await settled(promise)).toThrow("Error invoking remote method 'compute': Error: nope");
  });

  test('a channel that is not a string fails at once instead of never settling', async () => {
    const { bridge, posted } = evalBootstrap();
    expect(() => bridge.send(undefined as unknown as string)).toThrow(TypeError);
    expect(await settled(bridge.invoke(7 as unknown as string))).toThrow(TypeError);
    expect(posted).toEqual([]);
  });

  test('starts each document at its own id, so a reply from before a reload cannot match', () => {
    const first = evalBootstrap();
    const second = evalBootstrap();
    void first.bridge.invoke('a');
    void second.bridge.invoke('a');
    expect(JSON.parse(first.posted[0] ?? '').id).not.toBe(JSON.parse(second.posted[0] ?? '').id);
  });

  test('assigns distinct ids to concurrent invokes', () => {
    const { bridge, posted } = evalBootstrap();
    void bridge.invoke('a');
    void bridge.invoke('b');
    expect(JSON.parse(posted[0] ?? '').id).not.toBe(JSON.parse(posted[1] ?? '').id);
  });
});

describe('__bunmaska argument encoding', () => {
  test("a renderer send decodes in main with Electron's structured-clone values intact", () => {
    const { bridge, posted } = evalBootstrap();
    const args = [undefined, new Map([[1, new Set(['a'])]]), new Uint8Array([7]), new Date(5)];
    bridge.send('x', ...args);
    expect(decodeEnvelope(posted[0] ?? '')).toEqual({ kind: 'send', channel: 'x', args });
  });

  test('a main reply revives undefined and binary results in the renderer', async () => {
    const { bridge, posted } = evalBootstrap();
    const pending = bridge.invoke('read');
    const id = JSON.parse(posted[0] ?? '').id as number;
    bridge._dispatch(
      encodeEnvelope({ kind: 'reply', id, ok: true, result: [undefined, new Uint8Array([1, 2])] }),
    );
    expect(await pending).toEqual([undefined, new Uint8Array([1, 2])]);
  });

  test('an invoke with an uncloneable argument rejects without posting', async () => {
    const { bridge, posted } = evalBootstrap();
    expect(await settled(bridge.invoke('x', () => 1))).toThrow(/could not be cloned/);
    expect(() => bridge.send('x', Symbol('s'))).toThrow(/could not be cloned/);
    expect(posted).toEqual([]);
  });
});

describe('__bunmaska.on', () => {
  test('delivers a send envelope from main to a registered listener', () => {
    const { bridge } = evalBootstrap();
    const received: unknown[][] = [];
    bridge.on('news', (...args) => received.push(args));
    bridge._dispatch(JSON.stringify({ kind: 'send', channel: 'news', args: ['hello', 7] }));
    expect(received).toEqual([['hello', 7]]);
  });

  test('ignores send envelopes with no listener', () => {
    const { bridge } = evalBootstrap();
    expect(() =>
      bridge._dispatch(JSON.stringify({ kind: 'send', channel: 'nobody', args: [] })),
    ).not.toThrow();
  });

  test('invokes every registered listener for a channel in order', () => {
    const { bridge } = evalBootstrap();
    const order: number[] = [];
    bridge.on('multi', () => order.push(1));
    bridge.on('multi', () => order.push(2));
    bridge._dispatch(sendEnvelope('multi'));
    expect(order).toEqual([1, 2]);
  });
});

describe('__bunmaska.once', () => {
  test('fires exactly once then auto-removes', () => {
    const { bridge } = evalBootstrap();
    let calls = 0;
    bridge.once('tick', () => {
      calls += 1;
    });
    bridge._dispatch(sendEnvelope('tick'));
    bridge._dispatch(sendEnvelope('tick'));
    expect(calls).toBe(1);
  });

  test('passes the envelope args to the listener', () => {
    const { bridge } = evalBootstrap();
    const received: unknown[][] = [];
    bridge.once('tick', (...args) => received.push(args));
    bridge._dispatch(sendEnvelope('tick', ['a', 2]));
    expect(received).toEqual([['a', 2]]);
  });

  test('a once listener removed before dispatch never fires', () => {
    const { bridge } = evalBootstrap();
    let calls = 0;
    const fn = (): void => {
      calls += 1;
    };
    bridge.once('tick', fn);
    bridge.removeListener('tick', fn);
    bridge._dispatch(sendEnvelope('tick'));
    expect(calls).toBe(0);
  });
});

describe('__bunmaska.removeListener', () => {
  test('removes the specific listener and leaves the others', () => {
    const { bridge } = evalBootstrap();
    const hits: string[] = [];
    const a = (): void => void hits.push('a');
    const b = (): void => void hits.push('b');
    bridge.on('news', a);
    bridge.on('news', b);
    bridge.removeListener('news', a);
    bridge._dispatch(sendEnvelope('news'));
    expect(hits).toEqual(['b']);
  });

  test('a removed listener does not fire on a later dispatch', () => {
    const { bridge } = evalBootstrap();
    let calls = 0;
    const fn = (): void => {
      calls += 1;
    };
    bridge.on('news', fn);
    bridge._dispatch(sendEnvelope('news'));
    bridge.removeListener('news', fn);
    bridge._dispatch(sendEnvelope('news'));
    expect(calls).toBe(1);
  });

  test('removing an unknown listener is a no-op', () => {
    const { bridge } = evalBootstrap();
    expect(() => bridge.removeListener('news', () => undefined)).not.toThrow();
    expect(() => bridge.removeListener('missing', () => undefined)).not.toThrow();
  });

  test('removes only the first matching instance of a duplicated listener', () => {
    const { bridge } = evalBootstrap();
    let calls = 0;
    const fn = (): void => {
      calls += 1;
    };
    bridge.on('dup', fn);
    bridge.on('dup', fn);
    bridge.removeListener('dup', fn);
    bridge._dispatch(sendEnvelope('dup'));
    expect(calls).toBe(1);
  });
});

describe('__bunmaska.removeAllListeners', () => {
  test('clears a single channel when given one', () => {
    const { bridge } = evalBootstrap();
    const hits: string[] = [];
    bridge.on('news', () => void hits.push('news'));
    bridge.on('other', () => void hits.push('other'));
    bridge.removeAllListeners('news');
    bridge._dispatch(sendEnvelope('news'));
    bridge._dispatch(sendEnvelope('other'));
    expect(hits).toEqual(['other']);
  });

  test('clears every channel when given no argument', () => {
    const { bridge } = evalBootstrap();
    const hits: string[] = [];
    bridge.on('a', () => void hits.push('a'));
    bridge.on('b', () => void hits.push('b'));
    bridge.removeAllListeners();
    bridge._dispatch(sendEnvelope('a'));
    bridge._dispatch(sendEnvelope('b'));
    expect(hits).toEqual([]);
  });

  test('clearing an unknown channel is a no-op', () => {
    const { bridge } = evalBootstrap();
    expect(() => bridge.removeAllListeners('missing')).not.toThrow();
  });
});
