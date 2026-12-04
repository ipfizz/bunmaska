---
title: "contextBridge"
description: "Renderer-side API for exposing a safe, synchronous bridge from an isolated Bunmaska preload world to the page, with Electron's proxy and copy rules."
order: 6
---

Create a safe bridge from an isolated preload world into the page's main world. In Bunmaska the preload (and this `contextBridge`) run in a dedicated isolated JS world - `WKContentWorld 'BunmaskaPreload'` on macOS, the `BunmaskaPreload` named world on Linux - in each window's top frame only, so the page cannot see preload globals directly. `exposeInMainWorld` bridges across that boundary using a shared-`document` `CustomEvent` channel, materialising `window[apiKey]` in the page.
> **Windows caveat:** on Windows (WinCairo) there is no isolated-world API yet, so the bridge runs in the **page world** - the isolation guarantee is weaker than on macOS/Linux. Don't rely on world isolation as a security boundary on Windows; see the [parity page](/docs/migrating/parity).

As in Electron, the preload runs again in every page the window navigates to, and what it exposes goes with it. A window that may follow a link to content you do not control should refuse foreign pages with [`will-navigate`](/docs/api/web-contents#event-will-navigate).

Process: Renderer (preload)

The bridge follows Electron's rules: calls are synchronous, functions are proxied in both directions, and everything else is copied. The transport is a DOM event channel rather than Electron's V8 boundary, so a few values that Electron can pass cannot cross here; the method below lists them.

```ts
// Preload (runs in the isolated BunmaskaPreload world)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('app', {
  ping: () => ipcRenderer.invoke('ping'),
  onUpdate: (callback) => ipcRenderer.on('update', (_event, value) => callback(value)),
  version: '1.0.0',
});
```

```js
// Page (main world)
await window.app.ping(); // invoke returns a Promise, so this does too
window.app.onUpdate((value) => console.log(value));
window.app.version; // '1.0.0' (frozen)
```

## Methods

### `contextBridge.exposeInMainWorld(apiKey, api)`

- `apiKey` string - The key to inject the API onto `window` with. The API is accessible on `window[apiKey]`.
- `api` any - Your API: a function, string, number, boolean, array or object, nested as deep as you like, as in Electron. Exposing a key you already exposed, an object with a top-level member named `__proto__`, `constructor` or `prototype`, or a value the bridge cannot copy (see below) throws a `BunmaskaError` at expose time.

As in Electron, a key the page's `window` already has (`location`, `name`, `open` and the like) throws `Cannot bind an API on top of an existing property on the window object`. The preload can only check `window` as it was before page scripts ran: if you expose a key later and a page script has already defined it, the page keeps its own value and the console logs the refusal.

The page gets a copy of `api`, deep-frozen (except the bytes of a typed array, which JavaScript cannot freeze) and fixed at expose time: later changes on the preload side are not reflected, as in Electron. Values cross the same way in both directions - arguments, return values, promise results and the exposed value itself:

- **Functions are proxied.** Calling one runs your preload function right away and returns its result synchronously, as in Electron: `window.app.add(1, 2)` is `3`, not a Promise. A function the page passes in, such as a callback, becomes a proxy in the preload that calls back into the page, so `onUpdate(callback)` works, and so does returning an unsubscribe function. A method runs with `this` set to the object it sits on. Passing the same callback twice gives the preload two different proxies, as in Electron, so remove a listener with the function your `on` returned rather than the callback.
- **Promises are proxied.** A function that returns a Promise, like anything built on `ipcRenderer.invoke`, gives the page a Promise that settles the same way.
- **Errors cross as `Error` objects.** A function that throws throws a copy in the caller with the same `name`, `message` and `stack`; other properties are dropped, as in Electron. A thrown non-Error becomes an `Error` with its message.
- **Everything else is copied** with structured-clone rules: primitives, `undefined`, plain objects and arrays, `Date`, `RegExp`, `Map`, `Set`, `bigint`, `ArrayBuffer` and typed arrays. Only own enumerable properties are copied, so a class instance arrives as a plain object without its methods, and an inherited function never crosses. Exposing `ipcRenderer` itself gives the page an empty object, as Electron does since version 29: wrap the calls you mean to allow instead.

Where the DOM transport falls short of Electron:

- A circular structure, a symbol or a `WeakMap` cannot be copied: a call throws a `TypeError` (`An object could not be cloned`), and `exposeInMainWorld` throws a `BunmaskaError` naming the key. An object passed twice in one call arrives as two copies.
- DOM elements and `Blob`s arrive as empty objects, where Electron passes them. Pass an id or the data instead.

Calls have no timeout, as in Electron. A page that forges a call to a function you never exposed gets an error, not your code. Calling `exposeInMainWorld` outside the Bunmaska isolated preload world (where no cross-world channel exists) throws a `BunmaskaError`.

This is the only method on the module - and unlike Electron's, it is genuinely the whole surface.

```ts
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // proxied: the page gets invoke's Promise back
  readConfig: () => ipcRenderer.invoke('config:read'),

  // nested objects keep their functions
  notes: {
    save: (note) => ipcRenderer.invoke('note:save', note),
  },

  // the page's callback runs on every 'progress' message; the return value unsubscribes
  onProgress: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('progress', listener);
    return () => ipcRenderer.removeListener('progress', listener);
  },

  // synchronous: the page gets the value itself
  platform: () => process.platform,

  // frozen data, copied once at expose time
  appVersion: '1.4.2',
});
```

```js
// Page (main world)
const cfg = await window.electronAPI.readConfig();
await window.electronAPI.notes.save({ title: 'hi', body: 'there' });
const stop = window.electronAPI.onProgress((value) => console.log(value));
stop();
console.log(window.electronAPI.platform()); // e.g. 'darwin', no await
console.log(window.electronAPI.appVersion); // frozen string
```

## Not in Bunmaska (yet)

Bunmaska implements only `exposeInMainWorld`. The following Electron `contextBridge` members are **not** present in the source:

- **`exposeInIsolatedWorld(worldId, apiKey, api)`** - no arbitrary numeric world IDs. Bunmaska has exactly one isolated preload world (`BunmaskaPreload`); there is no API to target other worlds.
- **`executeInMainWorld(executionScript)`** (_Experimental_) - no way to serialize a function and run it in the main world from the preload.
