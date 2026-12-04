import { beforeEach, describe, expect, test } from 'bun:test';
import { type LogRecord, resetLogger, setLogSink } from '../../../../src/common/logger';
import {
  PRELOAD_ERROR_CHANNEL,
  WEB_FRAME_EXECUTE_CHANNEL,
} from '../../../../src/common/wire-names';
import { dispatchIpc, type IpcMainEvent, IpcMainImpl } from '../../../../src/main/api/ipc-main';
import type { WebContents } from '../../../../src/main/api/web-contents';
import type { InvokeEnvelope, SendEnvelope } from '../../../../src/main/ipc/ipc-protocol';

const send = (channel: string, ...args: unknown[]): SendEnvelope => ({
  kind: 'send',
  channel,
  args,
});
const invoke = (id: number, channel: string, ...args: unknown[]): InvokeEnvelope => ({
  kind: 'invoke',
  id,
  channel,
  args,
});
const eventFrom = (sender: WebContents): IpcMainEvent => ({
  type: 'frame',
  processId: 1,
  frameId: 1,
  sender,
  senderFrame: null,
  reply: () => undefined,
});
const event = eventFrom({} as WebContents);

let ipc: IpcMainImpl;
let listenerErrors: unknown[];
beforeEach(() => {
  listenerErrors = [];
  ipc = new IpcMainImpl((error) => listenerErrors.push(error));
});

describe('ipcMain.on / dispatch send', () => {
  test('invokes a registered listener with the event and args', async () => {
    const calls: Array<readonly unknown[]> = [];
    ipc.on('ping', (_e, ...args) => calls.push(args));
    await dispatchIpc(ipc, send('ping', 1, 'two'), event);
    expect(calls).toEqual([[1, 'two']]);
  });

  test('a send envelope produces no reply', async () => {
    ipc.on('ping', () => undefined);
    expect(await dispatchIpc(ipc, send('ping'), event)).toBeUndefined();
  });

  test('multiple listeners all fire', async () => {
    let count = 0;
    ipc.on('e', () => {
      count += 1;
    });
    ipc.on('e', () => {
      count += 1;
    });
    await dispatchIpc(ipc, send('e'), event);
    expect(count).toBe(2);
  });

  test('removeListener detaches a handler', async () => {
    let count = 0;
    const fn = (): void => {
      count += 1;
    };
    ipc.on('e', fn);
    ipc.removeListener('e', fn);
    await dispatchIpc(ipc, send('e'), event);
    expect(count).toBe(0);
  });

  test('once fires only on the first dispatch', async () => {
    let count = 0;
    ipc.once('e', () => {
      count += 1;
    });
    await dispatchIpc(ipc, send('e'), event);
    await dispatchIpc(ipc, send('e'), event);
    expect(count).toBe(1);
  });

  test('removeListener with the original function cancels a once listener', async () => {
    let count = 0;
    const onReady = (): void => {
      count += 1;
    };
    ipc.once('renderer-ready', onReady);
    ipc.removeListener('renderer-ready', onReady);
    await dispatchIpc(ipc, send('renderer-ready'), event);
    expect(count).toBe(0);
  });

  test('a function registered twice runs twice, as on an EventEmitter', async () => {
    let count = 0;
    const fn = (): void => {
      count += 1;
    };
    ipc.on('e', fn).addListener('e', fn);
    await dispatchIpc(ipc, send('e'), event);
    expect(count).toBe(2);
    expect(ipc.off('e', fn).listenerCount('e')).toBe(1);
  });

  test("a renderer channel named 'error' reaches its listener without EventEmitter's special case", async () => {
    const calls: unknown[] = [];
    ipc.on('error', (_e, value) => calls.push(value));
    await dispatchIpc(ipc, send('error', 'payload'), event);
    await dispatchIpc(ipc, send('newListener', 'ignored'), event);
    expect(calls).toEqual(['payload']);
  });
});

describe('ipcMain.handle / dispatch invoke', () => {
  test('returns an ok reply with the handler result', async () => {
    ipc.handle('add', (_e, a, b) => (a as number) + (b as number));
    expect(await dispatchIpc(ipc, invoke(1, 'add', 2, 3), event)).toEqual({
      kind: 'reply',
      id: 1,
      ok: true,
      result: 5,
    });
  });

  test('awaits an async handler', async () => {
    ipc.handle('slow', async (_e, x) => {
      await Promise.resolve();
      return (x as number) * 2;
    });
    expect(await dispatchIpc(ipc, invoke(2, 'slow', 21), event)).toEqual({
      kind: 'reply',
      id: 2,
      ok: true,
      result: 42,
    });
  });

  test('returns an error reply when no handler is registered', async () => {
    const reply = await dispatchIpc(ipc, invoke(3, 'missing'), event);
    expect(reply).toEqual({
      kind: 'reply',
      id: 3,
      ok: false,
      error: "Error: No handler registered for 'missing'",
    });
  });

  test("replies with the error's name and message, as Electron's toString does", async () => {
    class NotFoundError extends Error {
      override name = 'NotFoundError';
    }
    ipc.handle('boom', () => {
      throw new NotFoundError('kaboom');
    });
    expect(await dispatchIpc(ipc, invoke(4, 'boom'), event)).toEqual({
      kind: 'reply',
      id: 4,
      ok: false,
      error: 'NotFoundError: kaboom',
    });
  });

  test('logs a failing handler in main, naming the channel', async () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    try {
      ipc.handle('boom', () => {
        throw new Error('kaboom');
      });
      await dispatchIpc(ipc, invoke(8, 'boom'), event);
    } finally {
      resetLogger();
    }
    expect(records).toMatchObject([
      { level: 'error', message: "Error occurred in handler for 'boom':" },
    ]);
  });

  test('removeHandler unregisters the handler', async () => {
    ipc.handle('x', () => 1);
    ipc.removeHandler('x');
    const reply = await dispatchIpc(ipc, invoke(5, 'x'), event);
    expect(reply).toMatchObject({ ok: false });
  });

  test('a second handler for a channel throws, as in Electron', async () => {
    ipc.handle('x', () => 1);
    expect(() => ipc.handle('x', () => 2)).toThrow(
      "Attempted to register a second handler for 'x'",
    );
    expect(() => ipc.handleOnce('x', () => 2)).toThrow(/second handler/);
    expect(await dispatchIpc(ipc, invoke(6, 'x'), event)).toMatchObject({ ok: true, result: 1 });
  });
});

describe('ipcMain dispatch containment', () => {
  test('a throwing listener is reported as uncaught, and later listeners still run', async () => {
    let later = 0;
    const bug = new Error('listener bug');
    ipc.on('e', () => {
      throw bug;
    });
    ipc.on('e', () => {
      later += 1;
    });
    expect(await dispatchIpc(ipc, send('e'), event)).toBeUndefined();
    expect(later).toBe(1);
    expect(listenerErrors).toEqual([bug]);
  });

  test('an args array too large to spread does not reject a send', async () => {
    ipc.on('e', () => undefined);
    const huge: SendEnvelope = { kind: 'send', channel: 'e', args: new Array(1e6) };
    expect(await dispatchIpc(ipc, huge, event)).toBeUndefined();
    expect(listenerErrors).toHaveLength(1);
  });

  test('a handler throwing a non-printable value still replies with an error', async () => {
    ipc.handle('odd', () => {
      throw Object.create(null);
    });
    expect(await dispatchIpc(ipc, invoke(7, 'odd'), event)).toMatchObject({ id: 7, ok: false });
  });
});

describe('the reserved webFrame.executeJavaScript channel', () => {
  test("runs the preload's code in the sender's page world", async () => {
    const ran: string[] = [];
    const sender = {
      executeJavaScript: (code: string) => {
        ran.push(code);
        return Promise.resolve(42);
      },
    } as unknown as WebContents;
    const reply = await dispatchIpc(
      ipc,
      invoke(9, WEB_FRAME_EXECUTE_CHANNEL, 'answer'),
      eventFrom(sender),
    );
    expect(reply).toEqual({ kind: 'reply', id: 9, ok: true, result: 42 });
    expect(ran).toEqual(['answer']);
  });

  test('app code cannot claim it with a handler of its own', () => {
    expect(() => ipc.handle(WEB_FRAME_EXECUTE_CHANNEL, () => 1)).toThrow(/reserved/);
  });
});

describe('a preload that threw', () => {
  test("is logged naming its script, as Electron's main process does", async () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    try {
      await dispatchIpc(
        ipc,
        invoke(3, PRELOAD_ERROR_CHANNEL, '/app/preload.js', 'Error: boom'),
        event,
      );
    } finally {
      resetLogger();
    }
    expect(records.map((r) => [r.level, r.message])).toEqual([
      ['error', 'Unable to load preload script /app/preload.js: Error: boom'],
    ]);
  });
});
