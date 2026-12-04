import { crossWorldEndpointSource } from './cross-world-endpoint';

/**
 * The page and isolated worlds share `document`, so `contextBridge` talks over CustomEvents
 * on a per-window channel id. The baked strings here and in cross-world-endpoint.ts are the ONLY
 * protocol source; installCrossWorldHost runs the same text, so never fork it into TS.
 *
 * LIMITATIONS (by construction, do not paper over them):
 *  - Calls are synchronous, as in Electron: dispatchEvent runs the other world's listener, which
 *    calls the function and dispatches its reply, before it returns. A returned promise crosses
 *    as a promise; as in Electron there is no timeout, so one that never settles never does.
 *  - Values cross as text, COPIED by the IPC codec (Electron's structured-clone types): class
 *    instances lose their prototype, a shared reference arrives twice, a cycle, symbol or
 *    WeakMap throws, and DOM nodes and Blobs cannot cross. Functions and promises cross as ids
 *    into the sending world's registries, never as references; a collected proxy frees its id.
 *  - Only own enumerable properties are copied, so an inherited function never crosses.
 *  - The exposed value is copied and deep-frozen once, at expose time; later mutations on the
 *    isolated side are NOT reflected (Electron's rule).
 *  - The DOM channel is page-observable: a hostile page can see the events and forge messages,
 *    though it can only reach functions the preload handed it. This is weaker than Electron's
 *    V8-level boundary; the random channel id only deters accidental collisions.
 *  - Windows runs both scripts in the page world: the same protocol, without the isolation.
 *  - A key the page's window already has throws, as in Electron, only while page scripts have
 *    not run: the isolated world cannot see page globals, so a later clash is only logged.
 */

/** The shared globalThis key the isolated side reads the channel id from. */
export const CHANNEL_GLOBAL_KEY = '__bunmaskaBridgeChannel';

/** Electron's error for an `exposeInMainWorld` key the page's `window` already has. */
const EXISTING_PROPERTY_ERROR =
  'Cannot bind an API on top of an existing property on the window object';

/** What the isolated world holds that the page's `window` does not. */
const BRIDGE_GLOBALS = ['__bunmaska', CHANNEL_GLOBAL_KEY, 'contextBridge'];

/** A per-window random channel id naming the cross-world DOM events. */
export const generateChannelId = (): string =>
  `__bunmaska_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

/** The isolated-world snippet recording the channel id; inject it before the preload. */
export const generateIsolatedChannelSetup = (channelId: string): string =>
  `globalThis[${JSON.stringify(CHANNEL_GLOBAL_KEY)}] = ${JSON.stringify(channelId)};`;

/** The event the page world dispatches and the isolated world listens to. */
export const toIsolatedEvent = (channelId: string): string => `${channelId}:isolated`;

/** The event the isolated world dispatches and the page world listens to. */
export const toPageEvent = (channelId: string): string => `${channelId}:page`;

/**
 * The page-world script materialising a deep-frozen `window[key]` from each `announce`. It posts
 * `ready` now, on a microtask and on a macrotask, and the host answers every `ready`, so either
 * script may attach first.
 */
export const generatePageWorldStub = (channelId: string): string => `(function () {
  var doc = document;
  var CE = CustomEvent;
  var REFUSAL = ${JSON.stringify(EXISTING_PROPERTY_ERROR)};
${crossWorldEndpointSource(toPageEvent(channelId), toIsolatedEvent(channelId))}
  // Electron deep-freezes the exposed copy, functions included; typed arrays cannot be frozen.
  function deepFreeze(value) {
    var type = typeof value;
    if (
      value === null ||
      (type !== 'object' && type !== 'function') ||
      Object.isFrozen(value) ||
      ArrayBuffer.isView(value)
    ) {
      return value;
    }
    Object.freeze(value);
    var names = Object.getOwnPropertyNames(value);
    for (var i = 0; i < names.length; i += 1) {
      deepFreeze(value[names[i]]);
    }
    return value;
  }

  // Decode a key once: a second copy's proxies, once collected, would free ids the first still calls.
  var seen = new Set();
  function onOther(message) {
    if (message.t !== 'announce' || typeof message.key !== 'string' || seen.has(message.key)) {
      return;
    }
    seen.add(message.key);
    // Only a key exposed after page scripts ran gets here: the host refuses the rest (Electron).
    if (message.key in window) {
      console.error('contextBridge: "' + message.key + '" was not exposed: ' + REFUSAL);
      return;
    }
    Object.defineProperty(window, message.key, {
      value: deepFreeze(codec.unpack(message.value, hooks)),
      writable: false,
      configurable: false,
      enumerable: true,
    });
  }

  function ready() {
    post({ t: 'ready' });
  }

  ready();
  Promise.resolve().then(ready);
  setTimeout(ready, 0);
})();`;

/** The isolated-world host; inject it after the bootstrap and before the user preload. */
export const generateIsolatedHostSource = (channelId: string): string => `(function () {
  var g = globalThis;
  var doc = document;
  var CE = g.CustomEvent;
  var BRIDGE_GLOBALS = ${JSON.stringify(BRIDGE_GLOBALS)};
  // What the page's window also has: snapshot before the preload adds globals of its own.
  var preexisting = new Set();
  for (var o = g; o !== null; o = Object.getPrototypeOf(o)) {
    Object.getOwnPropertyNames(o).forEach(function (name) {
      preexisting.add(name);
    });
  }
${crossWorldEndpointSource(toIsolatedEvent(channelId), toPageEvent(channelId))}
  var surfaces = new Map();

  function onOther(message) {
    if (message.t === 'ready') {
      surfaces.forEach(function (value, key) {
        post({ t: 'announce', key: key, value: value });
      });
    }
  }

  // Packed once, so every replayed announce carries the same ids.
  function expose(key, api) {
    if (typeof key !== 'string') {
      throw new TypeError('contextBridge: the api key must be a string');
    }
    if (surfaces.has(key)) {
      throw new Error('contextBridge: "' + key + '" is already defined in the main world');
    }
    // Preloads run before page scripts, so the page's window holds only what both worlds share.
    if (preexisting.has(key) && BRIDGE_GLOBALS.indexOf(key) === -1) {
      throw new Error(${JSON.stringify(EXISTING_PROPERTY_ERROR)});
    }
    var names = api !== null && typeof api === 'object' ? Object.keys(api) : [];
    for (var i = 0; i < names.length; i += 1) {
      // These names would make the page's copy misreport its prototype.
      if (names[i] === '__proto__' || names[i] === 'constructor' || names[i] === 'prototype') {
        throw new Error('contextBridge: member name "' + names[i] + '" is not allowed');
      }
    }
    var value;
    try {
      value = codec.pack(api, hooks);
    } catch (error) {
      throw new Error(
        'contextBridge: the api exposed as "' + key + '" cannot be copied: ' + error.message
      );
    }
    surfaces.set(key, value);
    post({ t: 'announce', key: key, value: value });
  }

  if (!g.__bunmaska) {
    g.__bunmaska = {};
  }
  g.__bunmaska.exposeInMainWorld = expose;
  if (!g.contextBridge) {
    g.contextBridge = {};
  }
  g.contextBridge.exposeInMainWorld = expose;
})();`;

/** The `exposeInMainWorld` function the isolated host installs. */
export type ExposeFn = (key: string, api: unknown) => void;
