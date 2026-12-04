---
title: "webContents"
description: "Render and control the web page inside a BrowserWindow - Bunmaska's drop-in WebContents on system WebKit (macOS, Linux, and Windows)."
order: 3
---

`webContents` controls and observes the page rendered inside a [`BrowserWindow`](/docs/api/browser-window). You don't construct it directly - you reach it through `win.webContents` or the `webContents` module below, and most content methods on `BrowserWindow` delegate straight to it. It extends Node's `EventEmitter`, and on construction it bridges the native web view to `ipcMain`, so `ipcMain.handle` / `ipcRenderer.invoke` and `webContents.send` / `ipcRenderer.on` work with no per-window wiring.

A heads-up on scope: Bunmaska models exactly one frame per view - the top frame. Pages can still contain iframes, but the preload, the IPC bridge and `dom-ready` belong to the top frame only, and there is no frame tree (`mainFrame`, subframe events) and no debugger / CDP. Pages run in WebKit's own web process on every OS, as Chromium's renderers do; when it dies, macOS emits [`render-process-gone`](#event-render-process-gone-macos), and Linux and Windows don't report it yet. What follows is what the class actually exposes.

Once the owning window closes, `isDestroyed()` returns `true`, and the methods that reach the page throw `TypeError: Object has been destroyed`, as in Electron (the ones that return a Promise reject with it). A few that only read stored state, such as `getZoomFactor()` and `getUserAgent()`, keep answering.

## The `webContents` module

```ts
import { webContents } from 'bunmaska';

webContents.getAllWebContents().forEach((contents) => contents.send('theme', 'dark'));
```

Every web contents belongs to an open `BrowserWindow`, so these look through the open windows.

### `webContents.getAllWebContents()`

Returns `WebContents[]`: every open window's web contents, in window creation order.

### `webContents.getFocusedWebContents()`

Returns `WebContents | null`: the focused window's web contents, or `null` when no Bunmaska window has focus.

### `webContents.fromId(id)`

* `id` number - a `contents.id`, which is not the window's `id`.

Returns `WebContents | undefined`.

## Methods

### `contents.loadURL(url)`

* `url` string

Returns `Promise<void>` - the promise resolves when the page has finished loading (the main frame's `did-finish-load`) and rejects if the page fails to load, as in Electron. The rejection is an `Error` with Electron's fields: `code` (a Chromium name such as `ERR_CONNECTION_REFUSED`), `errno` (its number, `-102`) and `url`, and the message reads `ERR_CONNECTION_REFUSED (-102) loading 'http://localhost:5173/'`. A load replaced by another navigation (another `loadURL`, `reload`, `goBack`) rejects with `ERR_ABORTED` (`-3`); `stop()` and a closed window reject with `ERR_FAILED` (`-2`); a URL that does not parse rejects with `ERR_INVALID_URL` (`-300`) without navigating; and a scheme nothing serves (neither WebKit nor `protocol.handle`) rejects with `ERR_UNKNOWN_URL_SCHEME` (`-302`). A URL that changes only the fragment of the current page resolves at once. Where Bunmaska cannot name the engine's error, `code` is `ERR_FAILED`, `errno` is the engine's own number and the message adds its description. Ignoring the promise is safe: a failed load you don't await is not an unhandled rejection.

```ts
import { BrowserWindow } from 'bunmaska';

const win = new BrowserWindow({ width: 800, height: 600 });
const load = () =>
  win.loadURL('http://localhost:5173').catch(() => setTimeout(load, 200)); // dev server not up yet
load();
```

### `contents.loadFile(filePath[, options])`

* `filePath` string
* `options` Object (optional)
  * `hash` string (optional) - fragment appended after `#` (e.g. a hash-router route).
  * `query` Record<string, string> (optional) - query params serialized into the query string.
  * `search` string (optional) - raw query string; takes precedence over `query`.

Returns `Promise<void>`, the same promise as [`loadURL`](#contentsloadurlurl). Loads a local file. A relative path resolves against [`app.getAppPath()`](/docs/api/app#appgetapppath), as in Electron, and becomes a `file://` URL; in a packaged app, `__dirname` and `import.meta.dir` paths resolve to the files `bunmaska build` shipped (see [Building](/docs/building#paths-in-a-packaged-app)). The path is percent-encoded, so file names containing spaces, `#`, or `?` load correctly - which is exactly why a route fragment must go in `options.hash`, **not** inside `filePath` (a `#` in the path is now treated as a literal character in the file name, not a fragment separator).

```ts
win.webContents.loadFile('renderer/index.html');
```

```ts
// hash-router route + query -> file:///…/index.html?tab=account#/settings
win.webContents.loadFile('renderer/index.html', {
  hash: '/settings',
  query: { tab: 'account' },
});
```

The page gets Electron's default `file://` privileges on every engine: it may load other `file://` URLs, so a Vite build's `<script type="module">`, `fetch('./data.json')` and canvas reads of local images work. Universal access stays off, so requests to `http(s)` origins still follow CORS.

A UNC path (`\\server\share\…`) logs a warning: the WebKit file loader ignores the file-URL host, so copy the files locally or serve them over http instead.

### `contents.getURL()`

Returns `string` - the URL of the page shown, or `''` before the first page commits. As in Electron, it is the committed URL: while the next page is still loading it stays the old page's, and it follows `history.pushState` and fragment changes.

```ts
console.log(win.webContents.getURL());
```

### `contents.getTitle()`

Returns `string` - the page's current title, or `''`.

```ts
console.log(win.webContents.getTitle());
```

### `contents.isLoading()`

Returns `boolean` - whether a navigation is in progress: from a `loadURL` or `loadFile` call (before the engine reports anything, as in Electron) until that load finishes, fails or stops, and from `did-start-loading` to `did-stop-loading` for a navigation the page starts itself.

```ts
if (win.webContents.isLoading()) {
  console.log('still spinning');
}
```

### `contents.reload()`

Reloads the current page.

```ts
win.webContents.reload();
```

### `contents.reloadIgnoringCache()`

Reloads the current page, bypassing the cache. Wired on all three platforms.

```ts
win.webContents.reloadIgnoringCache();
```

### `contents.stop()`

Stops any in-progress load.

```ts
win.webContents.stop();
```

### `contents.goBack()`

Navigates back one entry in the session history, if possible.

```ts
if (win.webContents.canGoBack()) {
  win.webContents.goBack();
}
```

### `contents.goForward()`

Navigates forward one entry in the session history, if possible.

```ts
if (win.webContents.canGoForward()) {
  win.webContents.goForward();
}
```

### `contents.canGoBack()`

Returns `boolean` - whether there is a previous history entry to go back to.

### `contents.canGoForward()`

Returns `boolean` - whether there is a next history entry to go forward to.

### `contents.executeJavaScript(code)`

* `code` string

Returns `Promise<unknown>` - evaluates `code` in the page and resolves to the script's completion value, matching Electron's semantics: a bare expression resolves to its value, a returned `Promise` resolves to its fulfilled value, and a thrown error rejects. Only JSON-serializable results survive the trip (think `JSON.stringify`); a result JSON cannot encode rejects right away instead of hanging. There is no `userGesture` argument.

As in Electron, the page's Content-Security-Policy does not apply: the engine runs the code itself, so a page without `'unsafe-eval'` (Electron's quick-start CSP) still runs it. One expression (`document.title`, a function call, `(async () => { ... })()`) works everywhere. A script of several statements runs through the page's `eval` where the CSP allows it; under a CSP that refuses eval, it runs as a script of its own instead, where its completion value cannot be a `Promise` or a DOM object (macOS and Linux reject one; Windows resolves it to `undefined`). On Windows that path needs WinCairo's `WKPageCallAsyncJavaScript`, not yet verified on a real Windows machine; an engine without it rejects such a script under a strict CSP, so wrap it in one expression there.

As in Electron, the code waits until the page stops loading: called right after `loadURL` or `loadFile`, it runs in the new page once it has loaded, not in the old one or in `about:blank`. A window that has never started a load runs it at once, in its blank document. There is no time limit: the promise rejects only if the page navigates away or the window closes before the result arrives. Ignoring the promise is safe, so a fire-and-forget call never becomes an unhandled rejection.

```ts
await win.loadFile('index.html');
const title = await win.webContents.executeJavaScript('document.title');
const ua = await win.webContents.executeJavaScript('navigator.userAgent');
console.log(title, ua);
```

### `contents.insertCSS(css)`

* `css` string

Returns `Promise<string>` - injects the stylesheet into the current page and resolves to a key you can later pass to [`removeInsertedCSS`](#contentsremoveinsertedcsskey). It is an author stylesheet adopted by the document (`document.adoptedStyleSheets`), so a page whose Content-Security-Policy refuses inline styles still gets it, as in Electron; an engine without adopted stylesheets gets a `<style>` element instead. Like Electron's, it applies to the current page only: insert it again after a navigation (in `did-finish-load`, say). Note: there is no `options` argument.

```ts
const key = await win.webContents.insertCSS('body { background: #111; color: #eee; }');
```

### `contents.removeInsertedCSS(key)`

* `key` string

Returns `Promise<void>` - removes a stylesheet previously added with `insertCSS`.

```ts
await win.webContents.removeInsertedCSS(key);
```

### `contents.printToPDF()`

Returns `Promise<Buffer>` - renders the current page to a PDF and resolves to its bytes. _macOS and Linux._ The two differ, and neither matches Electron's paginated output yet:

- **macOS** returns **one page** as tall as the whole document, drawn with screen styles: no `@media print`, no page breaks, and backgrounds always print. A long invoice comes out as a single tall page.
- **Linux** prints through WebKitGTK and GTK's file printer to a temporary PDF file, paginated with print styles, and reads the bytes back. A failed print rejects with WebKit's error.

On Windows it is **engine-blocked**: the WinCairo WebKit2 C API exposes no PDF sink (confirmed by parsing the DLL exports), so it rejects there. Takes no options object (no page size, margins, etc. yet).

```ts
import { writeFile } from 'node:fs/promises';

const pdf = await win.webContents.printToPDF(); // macOS and Linux
await writeFile('out.pdf', pdf);
```

### `contents.capturePage()`

Returns `Promise<NativeImage>` - captures the visible page to a [`NativeImage`](/docs/api/native-image). _macOS, Linux._ On Windows it is **engine-blocked**: the WinCairo WebKit2 C API exposes no UI-process snapshot entry point (confirmed by parsing the DLL exports), so it rejects there. No `rect` / `opts` arguments.

```ts
const image = await win.webContents.capturePage(); // macOS + Linux
await writeFile('shot.png', image.toPNG());
```

### `contents.setZoomFactor(factor)`

* `factor` number - `1` = 100%.

Sets the page zoom factor natively. A factor that is not a finite number above `0` throws `InvalidArgumentError`, as Electron throws.

```ts
win.webContents.setZoomFactor(1.25);
```

### `contents.getZoomFactor()`

Returns `number` - the current zoom factor (last value set; defaults to `1`).

### `contents.setZoomLevel(level)`

* `level` number - `0` = 100%.

Sets zoom by level, where `factor = 1.2 ** level` (Electron's relation).

```ts
win.webContents.setZoomLevel(1); // ~120%
```

### `contents.getZoomLevel()`

Returns `number` - the current zoom level (the inverse of `setZoomLevel`).

### `contents.setVisualZoomLevelLimits(minimumLevel, maximumLevel)`

Accepted so Electron startup code runs, and resolves at once, but does nothing: pinch zoom follows WebKit's own default. The first call logs a warning.

### `contents.setUserAgent(userAgent)`

* `userAgent` string

Overrides the User-Agent string for subsequent navigations on this view. (No `userAgentMetadata` argument.)

```ts
win.webContents.setUserAgent('Bunmaska/1.0');
```

### `contents.getUserAgent()`

Returns `string` - the User-Agent set via `setUserAgent`, else the session's (see [`ses.getUserAgent()`](/docs/api/session#sesgetuseragent)).

### `contents.sendInputEvent(event)`

* `event` Object - a mouse **or** a keyboard event:
  * **Mouse** - `{ type, x, y, button? }`
    * `type` string - `'mouseDown'`, `'mouseUp'`, or `'mouseMove'`.
    * `x` number - client pixels from the view content's left edge.
    * `y` number - client pixels from the view content's top edge.
    * `button` string (optional) - `'left'` (default), `'middle'`, or `'right'`. Ignored for `mouseMove`.
  * **Keyboard** - `{ type, keyCode }`
    * `type` string - `'keyDown'`, `'keyUp'`, or `'char'`.
    * `keyCode` string - an Electron accelerator key: a single character (`'a'`, `'5'`) or a named key (`'Enter'`, `'Escape'`, `'Tab'`).

Synthesizes a **trusted** input event into the page. Unlike a script-dispatched DOM event (which the page sees as `isTrusted === false`), the page receives a real event with `isTrusted === true` - so this drives sites and widgets that reject synthetic clicks.

_Windows and the [Blink engine](/docs/concepts/engine#the-blink-engine-experimental)._ On WebKit's macOS and Linux backends it throws `UnsupportedPlatformError`. (On Windows the message is posted to the view's own HWND, so it works on a hidden window and never steals the user's focus.)

It validates before dispatch, so a bad event throws rather than firing something wrong: a `TypeError` on an unknown `type`, on a non-finite mouse `x` / `y` (so a typo can't fire a trusted click at `0,0`), or on an empty keyboard `keyCode`.

Coordinates are client pixels relative to the view content's top-left, correct at 100% display scale; per-monitor DPI scaling is a follow-up.

```ts
// click at (120, 48) in the page
win.webContents.sendInputEvent({ type: 'mouseMove', x: 120, y: 48 });
win.webContents.sendInputEvent({ type: 'mouseDown', x: 120, y: 48, button: 'left' });
win.webContents.sendInputEvent({ type: 'mouseUp', x: 120, y: 48, button: 'left' });

// type a character, then press Enter
win.webContents.sendInputEvent({ type: 'char', keyCode: 'a' });
win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
```

Limits on Windows today: there are no modifier keys, so a `modifiers` array is ignored and Shift, Ctrl and Alt come from the physical keyboard. `keyDown` and `keyUp` know letters, digits, Enter, Tab, Escape, Backspace, Space, Delete, the arrows, Home, End, PageUp and PageDown; any other key, F1-F24 included, does nothing (`char` types any single character). Coordinates are only guaranteed at 100% display scaling. See the [parity page](/docs/migrating/parity#webcontentssendinputevent) for the full list.

### `contents.setWindowOpenHandler(handler)`

* `handler` Function - receives `details` (`url`, `frameName`, `features`, `disposition`, `referrer`) and returns `{ action: 'allow' | 'deny', overrideBrowserWindowOptions?, outlivesOpener?, createWindow? }`.

Called before the page's `window.open()`, a `target="_blank"` link or a `target="_blank"` form opens a window. `{ action: 'allow' }` opens a real popup in a new `BrowserWindow`, sized by the page's `features` and then by `overrideBrowserWindowOptions`. The page gets a working window object back and the popup keeps `window.opener`, so OAuth popups that post back to their opener work, and [`did-create-window`](#event-did-create-window) fires. The popup closes when its opener does, unless you return `outlivesOpener: true`. `createWindow(options)` replaces `new BrowserWindow`: build a `BrowserWindow` from `options` before it returns, and return its `webContents` (there is no `WebContentsView`). With no handler every window opens, as in Electron; anything but an `allow` object denies.

Differences from Electron: `frameName` is always `''` (a named window is still reused), `features` holds only the size and position WebKit read, and only on macOS, so elsewhere the page cannot size its popup. `postBody` is never set, though a form's POST still reaches the popup. As in Electron, the popup runs no preload unless `overrideBrowserWindowOptions` names one; the session's [frame preloads](/docs/api/session#sesregisterpreloadscriptscript) still run in it.

```ts
import { shell } from 'bunmaska';

win.webContents.setWindowOpenHandler(({ url }) => {
  // The page chose this URL: hand the OS only web and mail links.
  if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) {
    void shell.openExternal(url);
  }
  return { action: 'deny' };
});
```

### `contents.openDevTools()`

Opens the developer tools (web inspector) for this view. Does nothing when the window was created with `webPreferences.devTools: false`, as in Electron. Best-effort: on macOS it relies on a private inspector SPI and logs a warning if unavailable; on Linux it uses the WebKitGTK inspector. On Windows it is **stubbed** (a no-op that logs a warning) - the WinCairo inspector is not wired. No `options` argument (no docking mode).

Pages get no inspector until this is called: on macOS and Linux WebKit's developer extras stay off until then. As in Electron, right-clicking a page shows no built-in menu (no Reload, no Inspect Element) on macOS and Linux; the page's own `contextmenu` event still fires, so build your menu there (send the position over IPC and call [`menu.popup`](/docs/api/menu)).

```ts
win.webContents.openDevTools();
```

### `contents.closeDevTools()`

Closes the developer tools. Best-effort. Stubbed (no-op) on Windows, like `openDevTools`.

### `contents.toggleDevTools()`

Opens the devtools if closed, closes them if open (tracked via Bunmaska's own open/closed flag).

```ts
win.webContents.toggleDevTools();
```

### `contents.isDevToolsOpened()`

Returns `boolean` - whether the devtools were last opened by Bunmaska and not since closed. This is Bunmaska's own bookkeeping flag, not a query of the live inspector window.

### `contents.isDestroyed()`

Returns `boolean` - whether the owning window has been closed/destroyed. After that, every other method throws `TypeError: Object has been destroyed`.

```ts
if (!win.webContents.isDestroyed()) {
  win.webContents.send('tick', Date.now());
}
```

### `contents.send(channel, ...args)`

* `channel` string
* `...args` any[]

Sends an event on `channel` to the renderer, where `ipcRenderer.on(channel, ...)` in the preload receives it. Arguments are copied with Electron's structured-clone rules, as `ipcRenderer`'s are: `undefined`, `NaN`, `Date`, `RegExp`, `Map`, `Set`, `bigint`, `ArrayBuffer`, typed arrays and `Error` arrive as themselves, and a Node `Buffer` arrives as a `Uint8Array`. A function, a symbol, a `Promise`, a `WeakMap` or a circular structure throws `InvalidArgumentError`. A `send` made while the page's bridge is not up yet is held and delivered once it is, on every platform: before the first load, and after each navigation commits until the new page reaches `dom-ready` (or its preload sends its first message), so a message fired right after `loadFile` or `loadURL` is not lost.

```ts
win.webContents.send('update-available', { version: '1.2.0' });
```

```ts
// preload.js - ipcRenderer lives here, not in the page
const { contextBridge, ipcRenderer } = require('electron');

let latest = null;
ipcRenderer.on('update-available', (_event, info) => {
  latest = info;
});
contextBridge.exposeInMainWorld('updates', { latest: () => latest });
```

```js
// page
const info = window.updates.latest(); // synchronous, as in Electron
```

## Events

`webContents` extends `EventEmitter`. Bunmaska emits a navigation-focused subset, driven by the native load callbacks on all three platforms - the navigation delegate on macOS, WebKitGTK load signals on Linux, the WebKit2 C API navigation client on Windows. Every event describes the main frame: iframes emit none.

### Event: 'will-navigate'

Returns:

* `details` Event - with `url`, `isSameDocument` (always `false`), `isMainFrame` (always `true`), `frame` (`null`: there is no `WebFrameMain`) and `initiator` (`null`).
* `url` string
* `isInPlace` boolean - always `false`.
* `isMainFrame` boolean - always `true`.
* `frameProcessId` Integer - the web contents' `id`.
* `frameRoutingId` Integer - always `1`, the main frame.

Emitted when the page or the user starts a main-frame navigation: a link, a form, `location`, a meta refresh. Calling `event.preventDefault()` cancels it and the page stays. As in Electron it is not emitted for your own `loadURL`, `loadFile` and `reload`, for server redirects, for fragment-only changes, or for iframes. A listener that throws lets the navigation go ahead and the error is reported.

This is Electron's [navigation lock](https://www.electronjs.org/docs/latest/tutorial/security#13-disable-or-limit-navigation): the preload, and whatever it exposes with `contextBridge`, runs in every page the window reaches, so a window that shows content you do not control should refuse foreign pages.

```ts
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, url) => {
    const target = new URL(url);
    if (target.origin !== 'https://app.example') {
      event.preventDefault();
      if (target.protocol === 'https:') {
        void shell.openExternal(url);
      }
    }
  });
});
```

Where it is asked differs by engine:

- **macOS** and **Blink** ask before the request goes out.
- **Linux** and **Windows** ask as the load starts: the engine names no frame any earlier, so the request is already on its way, but a refused page is stopped before it commits and never runs. They also ask about history steps (`history.back()`, and your own `goBack()` / `goForward()`). Windows is not yet verified on a real machine.

### Event: 'did-start-navigation'

Returns the same arguments as `will-navigate`; `preventDefault()` does nothing.

Emitted when a main-frame navigation starts, your own loads included. Fragment-only and `pushState` changes do not emit it.

### Event: 'did-start-loading'

Emitted when a load begins (the tab spinner starts).

```ts
win.webContents.on('did-start-loading', () => {
  console.log('loading…');
});
```

### Event: 'did-stop-loading'

Emitted when the load stops (the spinner stops).

### Event: 'dom-ready'

Emitted when the top frame's document is ready (`DOMContentLoaded`). Iframes do not emit it.

```ts
win.webContents.on('dom-ready', () => {
  void win.webContents.insertCSS('html { scroll-behavior: smooth; }');
});
```

### Event: 'did-finish-load'

Emitted when navigation is done and the page has loaded successfully.

```ts
win.webContents.on('did-finish-load', () => {
  console.log('loaded', win.webContents.getURL());
});
```

### Event: 'did-navigate'

Returns:

* `event` Event - an empty object (placeholder; no `preventDefault`).
* `url` string - the URL navigated to.

Emitted when a main-frame navigation completes. Note the leaner payload than Electron: no `httpResponseCode` / `httpStatusText`.

```ts
win.webContents.on('did-navigate', (_event, url) => {
  console.log('navigated to', url);
});
```

### Event: 'did-fail-load'

Returns:

* `event` Event - an empty object placeholder.
* `errorCode` Integer - a Chromium net error where Bunmaska knows the engine's error, see below.
* `errorDescription` string - the engine's own description.
* `validatedURL` string - the URL that failed to load.
* `isMainFrame` boolean - always `true`: iframes report no failures.
* `frameProcessId` Integer - the web contents' `id`.
* `frameRoutingId` Integer - always `1`.

Emitted when a load fails. Each engine's error is read in its own domain and mapped to the Chromium code Electron reports: a cancelled or superseded load is `-3` (`ERR_ABORTED`) everywhere, host not found `-105`, connection refused `-102` (a dev server not up yet), timed out `-7`, offline `-106` (macOS), file not found `-6`. A code Bunmaska does not know passes through unchanged, so it can be one of the engine's own. Unlike Electron, a cancelled navigation still emits `did-fail-load` with `-3`, so skip that code.

```ts
win.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
  if (code === -3 || !isMainFrame) return;
  console.error(`load failed (${code}): ${description} @ ${url}`);
});
```

### Event: 'page-title-updated'

Returns:

* `event` Event
* `title` string
* `explicitSet` boolean - always `true`.

Emitted when the page's `<title>` or `document.title` changes. A page without a title emits nothing, where Electron names a `file:` page after its file. The window takes the title too; see [`BrowserWindow`'s event](/docs/api/browser-window#event-page-title-updated).

### Event: 'did-create-window'

Returns:

* `window` BrowserWindow
* `details` Object
  * `url` string
  * `frameName` string - always `''`.
  * `options` BrowserWindowConstructorOptions - what the window was built with.
  * `referrer` Referrer - the opener page's URL, with the policy `strict-origin-when-cross-origin`.
  * `disposition` string - `foreground-tab`, `background-tab` or `new-window`.

Emitted after the page's `window.open()`, a `target="_blank"` link or form opened a window, unless [`setWindowOpenHandler`](#contentssetwindowopenhandlerhandler) denied it or built it with `createWindow`.

### Event: 'render-process-gone' _macOS_

Returns:

- `event` Event
- `details` Object
  - `reason` string - always `'crashed'`: WebKit does not say why its web process ended (a crash, the memory limit, a kill).
  - `exitCode` number - always `0`: WebKit does not report it.

Emitted when the page's web process dies, on WebKit's macOS backend; Linux, Windows and the Blink engine don't report it yet. The page stays blank, as in Electron, until you load it again:

```ts
win.webContents.on('render-process-gone', () => win.webContents.reload());
```

Sends wait for the next page's bridge, and `executeJavaScript` calls in flight reject.

### Event: 'destroyed'

Emitted once the owning window has closed, right after its `closed` event. By then `isDestroyed()` is `true`, so this is where per-window subscriptions end:

```ts
ipcMain.on('subscribe', (event) => {
  const unsubscribe = store.subscribe((state) => event.sender.send('state', state));
  event.sender.once('destroyed', unsubscribe);
});
```

## Properties

### `contents.id`

A `number` - process-unique id, matching Electron's `webContents.id`. Read-only.

```ts
console.log(win.webContents.id);
```

### `contents.session`

A [`Session`](/docs/api/session) - always `session.defaultSession`, since Bunmaska has one session. Read-only.

## Not in Bunmaska (yet)

Electron's `webContents` is huge; Bunmaska implements the navigation + scripting + IPC core and leaves the rest out. Notable gaps:

- **Module-level statics** - `webContents.fromFrame()` and `fromDevToolsTargetId()`.
- **The frame model** - `mainFrame`, `opener`, `frames`, and every multi-frame event (`will-frame-navigate`, `did-frame-navigate`, `did-frame-finish-load`, `did-navigate-in-page`). One view, one frame, no `WebFrameMain`.
- **`will-redirect` and `did-redirect-navigation`** - a server redirect is followed without asking; `will-navigate` is the only veto.
- **Process / lifecycle events** - `unresponsive` / `responsive`, `crashed`, `will-prevent-unload`; `render-process-gone` on Linux and Windows. Pages run in a separate WebKit web process on every OS, but only macOS reports its death so far.
- **DevTools protocol** - no `debugger` (CDP), no `inspectElement`, no `setDevToolsWebContents`. DevTools is open/close/toggle only.
- **Input & focus** - no `before-input-event` / `input-event`, `focus()` / `isFocused()`, `beginFrameSubscription`, `startDrag`. (`sendInputEvent` does exist, on Windows and the Blink engine - see above.)
- **Printing & content** - `print()` (only `printToPDF`, macOS and Linux; engine-blocked on Windows), `savePage`, `getPrintersAsync`, `findInPage` / `stopFindInPage`.
- **HTML fullscreen** - on macOS `element.requestFullscreen()` works (a video player's fullscreen button, a game): WebKit shows the element in a fullscreen window of its own, so `win.isFullScreen()` stays `false` and Electron's `enter-html-full-screen` / `leave-html-full-screen` events are not emitted. Closing the window ends the fullscreen element.
- **Page dialogs** - `alert()`, `confirm()` and `<input type="file">` open native sheets on macOS (an app-modal dialog while the window is hidden or minimized, so a `show: false` window waiting for `ready-to-show` can still be answered); `prompt()` returns `null` there, as it does in Electron. On Linux and Windows Bunmaska adds no handling of its own.
- **Editing & clipboard commands** - `undo`/`redo`/`cut`/`copy`/`paste`/`selectAll`/`replace`, `cut`-style menu wiring, `replaceMisspelling`.
- **Media / audio** - `isAudioMuted` / `setAudioMuted`, `setBackgroundThrottling`, `getOSProcessId`, `getProcessId`.
- **`capturePage` / `printToPDF` on Windows** - both are **engine-blocked**. `capturePage` and `printToPDF` work on macOS and Linux. The WinCairo WebKit2 C API exposes neither a PDF sink nor a UI-process snapshot.
- **DevTools on Windows** - `openDevTools` logs a warning and does nothing: the WinCairo inspector is not wired up yet.
- **Zoom plumbing** - `setVisualZoomLevelLimits` does nothing, and there is no `zoomLevel` persistence across reloads (zoom is stored in-memory and reapplied per `setZoomFactor`).
