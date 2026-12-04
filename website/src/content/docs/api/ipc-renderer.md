---
title: "ipcRenderer"
description: "Send asynchronous and fire-and-forget messages from a renderer process to the main process, and listen for messages coming back."
order: 5
---

The `ipcRenderer` module lets a renderer process (your web page) talk to the main process: fire-and-forget `send`, request/response `invoke`, and listeners for messages pushed back from main. It sits on the `globalThis.__bunmaska` bridge that Bunmaska installs into the preload world of every window's top frame, and it works on all three platforms - macOS (WKWebView), Linux (WebKitGTK), and Windows (WinCairo, where it runs in the page world).

Get it the way an Electron preload does. Every preload is bundled before it is injected, and the bundler maps `electron` (and `electron/renderer`, `electron/common`) to Bunmaska's renderer, so both forms work unchanged:

```js
// preload.js - CommonJS, as in Electron's own tutorial
const { contextBridge, ipcRenderer } = require('electron');
```

```ts
// preload.ts - ESM or TypeScript
import { contextBridge, ipcRenderer } from 'electron';
```

`import { ipcRenderer } from 'bunmaska/renderer'` is the same object. Use it **in your preload**, and expose a narrow surface to the page with `contextBridge` - the same rule as Electron with `contextIsolation: true`. On macOS and Linux isolation is always on, so the bridge exists only in the preload: a page script that calls `ipcRenderer` gets a `BunmaskaError` pointing at `contextBridge`.

## Methods

### `ipcRenderer.send(channel, ...args)`

* `channel` string
* `...args` unknown[]

Sends an asynchronous, fire-and-forget message to the main process over `channel`, which listens with `ipcMain.on`. There is no return value and no acknowledgement - if you need a result back, use `invoke`.

Arguments are copied with Electron's structured-clone rules: `undefined`, `NaN`, `Date`, `RegExp`, `Map`, `Set`, `bigint`, `ArrayBuffer`, typed arrays and `Error` (name, message, stack) all arrive as themselves, and a class instance arrives as a plain object. What structured clone refuses is refused here too: a function, a symbol, a `Promise`, a `WeakMap` or a circular reference throws a `TypeError` (`invoke` rejects with it). A DOM element or a `Blob` does not throw, unlike Electron: it arrives as an empty object, so send its data instead. A `channel` that is not a string throws a `TypeError` at once.

```ts
const { ipcRenderer } = require('electron');

ipcRenderer.send('counter:increment', 1);
ipcRenderer.send('log', { level: 'info', at: new Date() });
```

### `ipcRenderer.invoke(channel, ...args)`

* `channel` string
* `...args` unknown[]

Returns `Promise<unknown>` - resolves with the value the main-process handler returns.

Sends a message to the main process and waits for a single reply, correlated by a request id. The main process answers with `ipcMain.handle`. If the handler throws or rejects, the Promise rejects with Electron's message: `Error invoking remote method 'db:get': NotFoundError: missing` (the error's name and message, as its `toString()` prints them). As in Electron there is no timeout.

```ts
const { ipcRenderer } = require('electron');

// A preload is bundled to a classic script, so await inside a function.
async function loadUser(userId) {
  try {
    return await ipcRenderer.invoke('db:getUser', userId);
  } catch (err) {
    console.error('lookup failed:', err);
    return null;
  }
}
```

### `ipcRenderer.on(channel, listener)`

* `channel` string
* `listener` (event: IpcRendererEvent, ...args: unknown[]) => void

Listens on `channel`. When the main process pushes a message (via `webContents.send`), `listener` is called as `listener(event, ...args)`. `event.sender` is `ipcRenderer` itself, so `event.sender.send(...)` answers main; `event.ports` is always empty. Returns `ipcRenderer`, so calls chain. `addListener` is the same method.

```ts
const { ipcRenderer } = require('electron');

ipcRenderer.on('download:progress', (_event, percent) => {
  updateBar(percent);
});
```

### `ipcRenderer.once(channel, listener)`

* `channel` string
* `listener` (event: IpcRendererEvent, ...args: unknown[]) => void

Adds a one-time listener: it fires on the next message to `channel` and is then removed. The removal happens before the listener body runs, so a re-entrant dispatch can't fire it twice. Returns `ipcRenderer`.

```ts
ipcRenderer.once('app:ready', () => {
  console.log('main process is ready');
});
```

### `ipcRenderer.removeListener(channel, listener)`

* `channel` string
* `listener` (event: IpcRendererEvent, ...args: unknown[]) => void

Removes a listener added with `on`/`once` for `channel`; pass the same function reference. Returns `ipcRenderer`. `off` is the same method, so React-style cleanup code ports as is.

```ts
const onTick = (_event, time) => console.log(time);

ipcRenderer.on('clock:tick', onTick);
// later
ipcRenderer.off('clock:tick', onTick);
```

### `ipcRenderer.removeAllListeners([channel])`

* `channel` string (optional)

Removes every listener on `channel`. With no argument, removes all listeners on all channels. Returns `ipcRenderer`.

### `ipcRenderer.sendSync(channel, ...args)`

Always throws a `BunmaskaError` (code `ERR_NOT_SUPPORTED`): there is no synchronous IPC. Switch the call to `invoke`.

## Not in Bunmaska (yet)

* **`sendSync`** - throws, see above. A blocking round trip would freeze the page.
* **`postMessage(channel, message, [transfer])`** - no `MessagePort` transfer to main.
* **`sendToHost(channel, ...args)`** - Bunmaska has no `<webview>` tag.
* **The rest of the `EventEmitter` surface** - `ipcRenderer` has the listener methods above, not `emit`, `listenerCount` or `setMaxListeners`.
* **Object identity** - a value sent twice in one message arrives as two copies, and a circular structure is refused instead of rebuilt.
