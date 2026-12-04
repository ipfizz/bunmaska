---
title: "ipcMain"
description: "Main-process IPC router for receiving messages and invoke requests from renderer processes in Bunmaska."
order: 4
---

The `ipcMain` module receives messages sent from renderer processes. It registers fire-and-forget channel listeners (`on`/`once`) and request/response handlers (`handle`) that respond to `ipcRenderer.invoke`. In Bunmaska the transport is WebKit-backed (a `WKScriptMessageHandler` inbound, `evaluateJavaScript` outbound) rather than Chromium's IPC, but the router itself is transport-agnostic and the API mirrors Electron's.

As in Electron, `ipcMain` is a Node.js `EventEmitter` whose events are your channels, so `off`, `addListener`, `listenerCount`, `setMaxListeners` and friends all work. It is a singleton, imported from the main entry point:

```ts
import { ipcMain } from 'bunmaska';
```

To push messages the other way (main to renderer), use [`webContents.send`](/docs/api/web-contents); `ipcMain` only receives. Messages come from the preload's `ipcRenderer` (see [ipcRenderer](/docs/api/ipc-renderer)), and only from a window's top frame.

## Methods

### `ipcMain.on(channel, listener)`

* `channel` string
* `listener` Function
  * `event` IpcMainEvent
  * `...args` unknown[]

Listens on `channel`. When a renderer calls `ipcRenderer.send(channel, ...args)`, `listener` is called with `listener(event, ...args)`. Returns `this`, so calls chain; `addListener` is the same method. The `event` object carries `sender` (the originating `WebContents`) and `reply(channel, ...args)`; see [Properties](#properties). A listener that throws becomes an uncaught exception (Electron's error box, unless you handle `uncaughtException`), and the other listeners on the channel still run. A renderer channel named `error` or `newListener` is delivered like any other, never treated as `EventEmitter`'s special events.

```ts
import { ipcMain } from 'bunmaska';

ipcMain.on('counter:increment', (event, by: number) => {
  console.log('increment by', by, 'from', event.sender);
});
```

```ts
// preload.js
const { ipcRenderer } = require('electron');

ipcRenderer.send('counter:increment', 1);
```

### `ipcMain.once(channel, listener)`

* `channel` string
* `listener` Function
  * `event` IpcMainEvent
  * `...args` unknown[]

Adds a one-time `listener`. It fires the next time a message arrives on `channel`, then removes itself. Returns `this`.

```ts
import { ipcMain } from 'bunmaska';

ipcMain.once('app:ready-handshake', (event) => {
  console.log('renderer handshook once', event.sender);
});
```

### `ipcMain.removeListener(channel, listener)`

* `channel` string
* `listener` Function

Removes a specific `listener` previously added with `on` or `once` for `channel` (a `once` listener is found by the function you passed). Returns `this`; `off` is the same method. Pass the same function reference you registered.

```ts
import { ipcMain } from 'bunmaska';

const onPing = (event: unknown) => console.log('ping', event);

ipcMain.on('net:ping', onPing);
ipcMain.removeListener('net:ping', onPing);
```

### `ipcMain.removeAllListeners([channel])`

* `channel` string (optional)

Removes every listener registered on `channel`. With no argument, removes all listeners on all channels. Returns `this`. Note this only clears `on`/`once` listeners - it does not touch `handle` handlers (use `removeHandler` for those).

```ts
import { ipcMain } from 'bunmaska';

ipcMain.removeAllListeners('net:ping'); // one channel
ipcMain.removeAllListeners();           // everything
```

### `ipcMain.handle(channel, listener)`

* `channel` string
* `listener` Function\<Promise\<unknown\> | unknown\>
  * `event` IpcMainInvokeEvent
  * `...args` unknown[]

Registers a handler for an invokable IPC. It is called whenever a renderer runs `ipcRenderer.invoke(channel, ...args)`. If `listener` returns a Promise, its resolved value is sent back as the reply; otherwise the plain return value is used. There is exactly **one** handler per channel: as in Electron, a second `handle` (or `handleOnce`) on the same channel throws `Attempted to register a second handler for '<channel>'`, so call `removeHandler` first.

Arguments and the result are copied with Electron's structured-clone rules (`undefined`, `Date`, `Map`, `Set`, `bigint`, typed arrays, `Error` and friends arrive as themselves). A result structured clone refuses (a function, a symbol, a circular structure) rejects the `invoke` instead of leaving it waiting forever.

If the handler throws (or rejects), main logs `Error occurred in handler for '<channel>':` with the error, and the renderer's `invoke` rejects with `Error invoking remote method '<channel>': <Name>: <message>`, exactly as in Electron. The stack and custom properties stay in main.

```ts
import { ipcMain } from 'bunmaska';

ipcMain.handle('fs:read-config', async (event, name: string) => {
  const file = Bun.file(`./config/${name}.json`);
  return await file.json();
});
```

```ts
// preload.js (bundled to a classic script, so no top-level await)
const { ipcRenderer } = require('electron');

ipcRenderer.invoke('fs:read-config', 'app').then((config) => console.log(config));
```

### `ipcMain.handleOnce(channel, listener)`

* `channel` string
* `listener` Function\<Promise\<unknown\> | unknown\>
  * `event` IpcMainInvokeEvent
  * `...args` unknown[]

Like `handle`, but the handler is removed as soon as the first `invoke` reaches it, before it runs, so a second `invoke` that arrives while the first is still running already gets the rejection. Subsequent invokes on the channel get the "no handler registered" rejection until you register again.

```ts
import { ipcMain } from 'bunmaska';

ipcMain.handleOnce('license:activate', async (event, key: string) => {
  return activate(key); // only honored once
});
```

### `ipcMain.removeHandler(channel)`

* `channel` string

Removes the handler registered for `channel`, if any. After this, an `invoke` on the channel rejects with `Error invoking remote method '<channel>': Error: No handler registered for '<channel>'`.

```ts
import { ipcMain } from 'bunmaska';

ipcMain.removeHandler('fs:read-config');
```

## Events

`ipcMain`'s events are the channels renderers send on; it has no lifecycle events of its own. The channels that start with `__bunmaska:` are Bunmaska's own: `__bunmaska:webFrame.executeJavaScript` serves the preload's [`webFrame.executeJavaScript`](/docs/api/web-frame), and `__bunmaska:preload-error` reports a preload that threw. `handle` and `handleOnce` refuse both.

## Properties

`ipcMain` has no properties beyond the `EventEmitter` ones.

The `event` argument passed to your listeners and handlers carries, on both `IpcMainEvent` and `IpcMainInvokeEvent`:

* `event.sender` - the `WebContents` that sent the message. `BrowserWindow.fromWebContents(event.sender)` finds its window.
* `event.senderFrame` - the frame that sent it, as it was when it sent: `url` and `origin` (`'null'` for an opaque one), plus `name`, `top` (itself), `parent` (`null`), `processId` and `routingId`. It is read from the sending page's `location` by the preload's bridge, so it names the page that really sent the message, even mid-navigation. It is a snapshot, not a live `WebFrameMain`: it has no methods and does not follow later navigations. `null` for a message that named no frame.
* `event.type` (`'frame'`), `event.processId` (the web contents' `id`) and `event.frameId` (always `1`: only the main frame runs the preload).
* `event.reply(channel, ...args)` - on `IpcMainEvent` only (the `on`/`once` event), as in Electron: sends back to the renderer the message came from, the same as `event.sender.send(...)`.

Electron's sender check works unchanged:

```ts
const validateSender = (frame) => frame !== null && frame.origin === 'https://app.example';

ipcMain.handle('get-secrets', (event) => {
  if (!validateSender(event.senderFrame)) return null;
  return getSecrets();
});
```

Check `senderFrame`, not `event.sender.getURL()`: the window may have moved to another page since the message was sent.

## Not in Bunmaska (yet)

The router covers the everyday `on`/`once`/`handle` flow, but several Electron members are absent:

* **Synchronous IPC (`event.returnValue`)** - there is no synchronous `ipcRenderer.sendSync` path, so listeners cannot set `event.returnValue` to reply inline. Use `handle`/`invoke` for request/response instead.
* **A live `WebFrameMain`** - `event.senderFrame` is a read-only snapshot without `send`, `executeJavaScript` or `frames`, and iframe-level addressing is not modeled.
* **`event.ports` and `MessagePort` transfer** - `MessagePortMain` / `postMessage` channels are not implemented. Values are copied, never transferred, and a circular structure is refused rather than rebuilt.

Everything in the [Methods](#methods) section above is genuinely wired and exercised without FFI. The router is platform-neutral and the renderer-to-main transport (the WebKit script-message channel) works on all three platforms - macOS, Linux, and Windows.

One security note for Windows: there is no isolated world there yet, so the bridge lives in the page world and **any page script can invoke any handler**, with a `senderFrame` it wrote itself. If a window may load content you do not control, refuse foreign pages with [`will-navigate`](/docs/api/web-contents#event-will-navigate) rather than trusting `senderFrame` there.
