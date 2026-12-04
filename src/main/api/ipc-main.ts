import { EventEmitter } from 'node:events';
import { createLogger } from '../../common/logger';
import { reportCallbackError } from '../../common/report-error';
import { PRELOAD_ERROR_CHANNEL, WEB_FRAME_EXECUTE_CHANNEL } from '../../common/wire-names';
import type { FrameStamp, InvokeEnvelope, ReplyEnvelope, SendEnvelope } from '../ipc/ipc-protocol';
import type { WebContents } from './web-contents';

/**
 * The frame a message came from, as it was when it sent: Electron's `WebFrameMain` subset that
 * sender checks read. A snapshot, so it never follows a later navigation.
 */
export type SenderFrame = {
  readonly url: string;
  /** RFC 6454: `'https://app.example'`, or `'null'` for an opaque origin. */
  readonly origin: string;
  readonly name: string;
  readonly top: SenderFrame;
  readonly parent: null;
  readonly processId: number;
  readonly routingId: number;
};

export type IpcMainInvokeEvent = {
  readonly type: 'frame';
  /** The sender's {@link WebContents.id}: one web view, one process. */
  readonly processId: number;
  /** Always the main frame's: Bunmaska runs the preload in no iframe. */
  readonly frameId: number;
  readonly sender: WebContents;
  /** `null` when the message named no frame; see {@link FrameStamp} for who can forge it. */
  readonly senderFrame: SenderFrame | null;
};

export type IpcMainEvent = IpcMainInvokeEvent & {
  /** Sends to the renderer the message came from. */
  reply(channel: string, ...args: readonly unknown[]): void;
};

// The renderer chooses these values, so Electron types them `any`: a listener may annotate
// `(event, a: number)` and must compile; ipc-protocol.ts still validates the envelope.
// biome-ignore lint/suspicious/noExplicitAny: Electron's own IPC signatures, see above.
type IpcArgs = any[];

const log = createLogger('ipc-main');

/** Electron replies with `error.toString()`, so the renderer sees `Name: message`. */
const describeError = (error: unknown): string => {
  try {
    return String(error);
  } catch {
    return 'non-printable error';
  }
};

type Listener = (event: IpcMainEvent, ...args: IpcArgs) => void;
type Handler = (event: IpcMainInvokeEvent, ...args: IpcArgs) => unknown;

// Served before app handlers: webFrame code must run in the page world, never the preload's (S12-11).
const RESERVED_HANDLERS: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  [WEB_FRAME_EXECUTE_CHANNEL, (event, code) => event.sender.executeJavaScript(String(code))],
  [
    PRELOAD_ERROR_CHANNEL,
    (_event, path, error) =>
      log.error(`Unable to load preload script ${String(path)}: ${String(error)}`),
  ],
]);

type Dispatch = (
  ipc: IpcMainImpl,
  envelope: SendEnvelope | InvokeEnvelope,
  event: IpcMainEvent,
) => Promise<ReplyEnvelope | undefined>;

// Filled by IpcMainImpl's static block, so the transport entry is no member of `ipcMain`.
let dispatchTo: Dispatch;

/** Electron's `ipcMain`: an EventEmitter (D023) whose events are the renderer's channels. */
export class IpcMainImpl extends EventEmitter {
  readonly #handlers = new Map<string, Handler>();
  readonly #onListenerError: (error: unknown) => void;

  static {
    dispatchTo = (ipc, envelope, event) => ipc.#dispatch(envelope, event);
  }

  /** `onListenerError` receives a listener's throw; by default it becomes an uncaught exception. */
  constructor(onListenerError: (error: unknown) => void = reportCallbackError) {
    super();
    this.#onListenerError = onListenerError;
  }

  override on(channel: string, listener: Listener): this {
    return super.on(channel, listener);
  }

  override addListener(channel: string, listener: Listener): this {
    return super.addListener(channel, listener);
  }

  override once(channel: string, listener: Listener): this {
    return super.once(channel, listener);
  }

  override removeListener(channel: string, listener: Listener): this {
    return super.removeListener(channel, listener);
  }

  override off(channel: string, listener: Listener): this {
    return super.off(channel, listener);
  }

  #assertNoHandler(channel: string): void {
    if (RESERVED_HANDLERS.has(channel)) {
      throw new Error(`'${channel}' is reserved for Bunmaska's own IPC`);
    }
    if (this.#handlers.has(channel)) {
      throw new Error(`Attempted to register a second handler for '${channel}'`);
    }
  }

  handle(channel: string, handler: Handler): void {
    this.#assertNoHandler(channel);
    this.#handlers.set(channel, handler);
  }

  handleOnce(channel: string, handler: Handler): void {
    this.#assertNoHandler(channel);
    const wrapper: Handler = (event, ...args) => {
      this.#handlers.delete(channel);
      return handler(event, ...args);
    };
    this.#handlers.set(channel, wrapper);
  }

  removeHandler(channel: string): void {
    this.#handlers.delete(channel);
  }

  async #dispatch(
    envelope: SendEnvelope | InvokeEnvelope,
    event: IpcMainEvent,
  ): Promise<ReplyEnvelope | undefined> {
    if (envelope.kind === 'send') {
      // Never emit(): a renderer-chosen 'error' or 'newListener' must not hit EventEmitter's cases.
      for (const listener of this.rawListeners(envelope.channel) as Listener[]) {
        try {
          listener.call(this, event, ...envelope.args);
        } catch (error) {
          this.#onListenerError(error);
        }
      }
      return undefined;
    }
    return this.#dispatchInvoke(envelope, event);
  }

  async #dispatchInvoke(
    envelope: InvokeEnvelope,
    event: IpcMainInvokeEvent,
  ): Promise<ReplyEnvelope> {
    const handler = RESERVED_HANDLERS.get(envelope.channel) ?? this.#handlers.get(envelope.channel);
    try {
      if (handler === undefined) {
        throw new Error(`No handler registered for '${envelope.channel}'`);
      }
      const result = await handler(event, ...envelope.args);
      return { kind: 'reply', id: envelope.id, ok: true, result };
    } catch (error) {
      log.error(`Error occurred in handler for '${envelope.channel}':`, error);
      return { kind: 'reply', id: envelope.id, ok: false, error: describeError(error) };
    }
  }
}

/** Electron's `ipcMain`. */
export const ipcMain = new IpcMainImpl();

/** The transport's entry: a reply envelope for `invoke`, `undefined` for `send`. @internal */
export const dispatchIpc: Dispatch = (ipc, envelope, event) => dispatchTo(ipc, envelope, event);
