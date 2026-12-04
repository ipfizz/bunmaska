import { BunmaskaError } from '../../common/errors';

/** IPC over `globalThis.__bunmaska`; listeners get an event first, as in Electron. */

type BridgeListener = (...args: unknown[]) => void;

type RendererBridge = {
  send: (channel: string, ...args: unknown[]) => void;
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  on: (channel: string, listener: BridgeListener) => void;
  once: (channel: string, listener: BridgeListener) => void;
  removeListener: (channel: string, listener: BridgeListener) => void;
  removeAllListeners: (channel?: string) => void;
};

/** `sender` is `ipcRenderer` itself; `ports` stays empty (no MessagePort transfer). */
export type IpcRendererEvent = {
  readonly sender: IpcRenderer;
  readonly ports: readonly unknown[];
};

// Main chooses these values, so Electron types them `any`: a listener may annotate
// `(event, value: number)` and must compile; the bridge still decodes and validates them.
// biome-ignore lint/suspicious/noExplicitAny: Electron's own IPC signatures, see above.
type IpcArgs = any[];

export type IpcRendererListener = (event: IpcRendererEvent, ...args: IpcArgs) => void;

export type IpcRenderer = {
  send(channel: string, ...args: unknown[]): void;
  /** Resolves with what the main handler returned (Electron types it `any` too). */
  // biome-ignore lint/suspicious/noExplicitAny: Electron's own signature, see IpcArgs.
  invoke(channel: string, ...args: unknown[]): Promise<any>;
  /** Always throws: there is no synchronous IPC, use {@link IpcRenderer.invoke}. */
  sendSync(channel: string, ...args: unknown[]): never;
  on(channel: string, listener: IpcRendererListener): IpcRenderer;
  addListener(channel: string, listener: IpcRendererListener): IpcRenderer;
  once(channel: string, listener: IpcRendererListener): IpcRenderer;
  removeListener(channel: string, listener: IpcRendererListener): IpcRenderer;
  off(channel: string, listener: IpcRendererListener): IpcRenderer;
  removeAllListeners(channel?: string): IpcRenderer;
};

const getBridge = (): RendererBridge => {
  const bridge = Reflect.get(globalThis, '__bunmaska') as RendererBridge | undefined;
  if (bridge === undefined) {
    throw new BunmaskaError(
      'ipcRenderer is only available in the preload (isolated world); expose what the page needs with contextBridge',
    );
  }
  return bridge;
};

type WrapperEntry = { channel: string; listener: IpcRendererListener; wrapper: BridgeListener };

/** Create the `ipcRenderer` object bound to the current page's bridge. */
export const createIpcRenderer = (): IpcRenderer => {
  // The bridge holds the wrapper, not the listener, so removeListener must find the wrapper.
  const wrappers: WrapperEntry[] = [];

  const event = (): IpcRendererEvent => ({ sender: api, ports: [] });

  const takeWrapper = (
    channel: string,
    listener: IpcRendererListener,
  ): BridgeListener | undefined => {
    const index = wrappers.findIndex((e) => e.channel === channel && e.listener === listener);
    if (index === -1) {
      return undefined;
    }
    const [entry] = wrappers.splice(index, 1);
    return entry?.wrapper;
  };

  const on = (channel: string, listener: IpcRendererListener): IpcRenderer => {
    const bridge = getBridge();
    const wrapper: BridgeListener = (...args) => listener.call(api, event(), ...args);
    wrappers.push({ channel, listener, wrapper });
    bridge.on(channel, wrapper);
    return api;
  };

  const removeListener = (channel: string, listener: IpcRendererListener): IpcRenderer => {
    const wrapper = takeWrapper(channel, listener);
    if (wrapper !== undefined) {
      getBridge().removeListener(channel, wrapper);
    }
    return api;
  };

  const methods: IpcRenderer = {
    send(channel, ...args) {
      getBridge().send(channel, ...args);
    },
    invoke(channel, ...args) {
      return getBridge().invoke(channel, ...args);
    },
    sendSync() {
      throw new BunmaskaError(
        'ipcRenderer.sendSync is not supported in Bunmaska (no synchronous IPC); use ipcRenderer.invoke',
        { code: 'ERR_NOT_SUPPORTED' },
      );
    },
    on,
    addListener: on,
    once(channel, listener) {
      const bridge = getBridge();
      // The bridge drops a fired once, so drop this exact entry, not an `on` of the same listener.
      const wrapper: BridgeListener = (...args) => {
        const index = wrappers.findIndex((e) => e.wrapper === wrapper);
        if (index !== -1) {
          wrappers.splice(index, 1);
        }
        listener.call(api, event(), ...args);
      };
      wrappers.push({ channel, listener, wrapper });
      bridge.once(channel, wrapper);
      return api;
    },
    removeListener,
    off: removeListener,
    removeAllListeners(channel) {
      if (channel === undefined) {
        wrappers.length = 0;
      } else {
        for (let i = wrappers.length - 1; i >= 0; i -= 1) {
          if (wrappers[i]?.channel === channel) {
            wrappers.splice(i, 1);
          }
        }
      }
      getBridge().removeAllListeners(channel);
      return api;
    },
  };
  // Inherited, as on Electron's class instance, so contextBridge copies an exposed one as {}.
  const api: IpcRenderer = Object.create(methods);
  return api;
};
