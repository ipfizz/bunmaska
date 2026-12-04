---
title: "session"
description: "The main-process session module in Bunmaska: a default session with a cookie store (macOS/Linux), a User-Agent override, frame preloads and storage-data clearing."
order: 22
---

In Electron, `session` is the kitchen sink for cookies, cache, proxy, permissions, network interception and more. In Bunmaska it is currently a much smaller thing: a single **default session** that owns a **cookie store** (`ses.cookies` - get/set/remove, on macOS and Linux), a process-wide User-Agent override, the preloads every window runs, a permission handler, and a data-store clear. That is the honest extent of it today - no partitions, no proxy, no `webRequest`.

Process: Main

The module exposes one object, `session`, with `defaultSession` and `fromPartition`. Every window shares the one default session.

```ts
import { app, session } from 'bunmaska';

app.whenReady().then(() => {
  console.log(session.defaultSession.getUserAgent()); // the engine's own until you set one
});
```

## Properties

### `session.defaultSession`

A `Session` object - the app's single default session. Unlike Electron, this is the *only* session Bunmaska gives you; there is no per-partition or per-path session yet.

```ts
import { session } from 'bunmaska';

const ses = session.defaultSession;
ses.setUserAgent('MyApp/1.0');
```

## Methods

### `session.fromPartition(partition[, options])`

Returns the default session for `''`, as Electron does. Any other partition throws a `BunmaskaError` with code `ERR_NOT_SUPPORTED`: Bunmaska has one session, and handing back the default one would silently share its cookies and storage with a window that asked for its own.

## Class: Session

A `Session` is not constructed directly - you reach it through `session.defaultSession`. It carries the cookie store, the User-Agent override, the frame preloads, the permission handler and the data-clearing call. It is an `EventEmitter`, as in Electron, though it emits no events yet.

### `ses.setPermissionRequestHandler(handler)`

* `handler` Function | null - `(webContents, permission, callback, details)`, as in Electron. Call `callback(granted)` once, now or later; `details` has `requestingUrl`, `isMainFrame` and, for `media`, `mediaTypes`.

Bunmaska consults it where the engine asks before granting: on _macOS_ (12 or later) that is the camera and microphone (`'media'`). Without a handler, or after `setPermissionRequestHandler(null)`, WebKit shows its own prompt. The [Blink engine](/docs/concepts/engine#the-blink-engine-experimental) asks for every permission and grants it when no handler is set, as Electron does. A handler that throws denies the request, and the error is reported like any uncaught exception.

Linux and Windows engines don't ask the app: WebKitGTK denies what it is not told to allow, and WinCairo decides on its own. There, creating a window while a handler is set logs a one-time warning that it goes unheard.

```ts
import { session } from 'bunmaska';

session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
  callback(permission === 'media');
});
```

### `ses.setPermissionCheckHandler(handler)`

Accepted, but never called: WebKit answers permission checks (`navigator.permissions.query`) itself. Setting one logs a one-time warning.

### `ses.webRequest` _Readonly_

Reading it throws a `BunmaskaError` with code `ERR_NOT_SUPPORTED`. WebKit offers no request interception, and a filter or header hook that silently did nothing would leave the app exposed. For the common Content-Security-Policy header, use a `<meta http-equiv="Content-Security-Policy">` tag in your page instead.

### `ses.cookies` _Readonly_

A `Cookies` object for the session's cookie store. _macOS, Linux_ - on Windows every method rejects with an `UnsupportedPlatformError`, because the WinCairo WebKit C API exposes no cookie read/write entry points (it can delete-all, which `clearStorageData` uses, but not enumerate or set). On the [Blink engine](/docs/concepts/engine#the-blink-engine-experimental) they reject too, for now.

One macOS surprise worth knowing before you debug a "leaked" login: WebKit keys its default data store by process, and every unbundled run (`bunmaska dev`, `bun main.ts`) is the same `bun` process, so they all share one cookie jar and one set of web storage. A built `.app` gets a store of its own.

```ts
import { session } from 'bunmaska';

const { cookies } = session.defaultSession;
```

## Class: Cookies

Query and modify the session's cookies - Electron's `Cookies` subset. It is an `EventEmitter`, but the `changed` event never fires. `cookies.flushStore()` resolves at once, because WebKit writes cookies to disk itself.

### `cookies.get(filter)`

`get(filter?: { url?: string; name?: string; domain?: string; path?: string }): Promise<Cookie[]>` _macOS, Linux_

Resolves with the cookies matching `filter`; an empty or omitted filter returns all cookies. `url` matches the cookies a request to it would carry (RFC 6265): a host-only cookie only for its exact host, a domain cookie for that domain and its subdomains, the path by prefix, and a `secure` cookie only for `https:`/`wss:`. `domain` matches the cookie's domain or any subdomain of it.

Each `Cookie` is `{ name, value, domain, path, secure, httpOnly, expirationDate? }` - `expirationDate` is unix seconds, and its absence means a session cookie.

```ts
const all = await session.defaultSession.cookies.get({});
const forSite = await session.defaultSession.cookies.get({ url: 'https://example.com' });
```

### `cookies.set(details)`

`set(details: { url: string; name?: string; value?: string; domain?: string; path?: string; secure?: boolean; httpOnly?: boolean; expirationDate?: number }): Promise<void>` _macOS, Linux_

Stores a cookie. `url` is required (the promise rejects with `InvalidArgumentError` without one). Without a `domain`, the cookie is host-only: it belongs to the url's host and is not sent to subdomains. An explicit `domain` is stored with a leading dot, so it covers subdomains too. `path` defaults to `/` (not the url's directory, as RFC 6265 would pick). Omitting `expirationDate` makes a session cookie; Linux clamps an expiry more than about 68 years out.

`httpOnly` and `secure` persist on both platforms. `sameSite` cannot be set: macOS stores Electron's default, `lax`.

```ts
await session.defaultSession.cookies.set({
  url: 'https://example.com',
  name: 'token',
  value: 'abc123',
  expirationDate: Date.now() / 1000 + 86400,
});
```

### `cookies.remove(url, name)`

`remove(url: string, name: string): Promise<void>` _macOS, Linux_

Deletes every cookie named `name` that matches `url`'s host and path. Both arguments are required: a missing one rejects with `InvalidArgumentError`.

```ts
await session.defaultSession.cookies.remove('https://example.com', 'token');
```

### `ses.registerPreloadScript(script)`

* `script` Object
  * `type` string - `'frame'` or `'service-worker'`.
  * `id` string (optional) - a unique id; Bunmaska makes one up when you leave it out.
  * `filePath` string - an absolute path to the script.

Returns `string` - the script's id. A `frame` preload runs in every window created afterwards, before the window's own `webPreferences.preload`, bundled and wrapped exactly as that one is, so `require('electron')` works in it. Libraries use this to set up their renderer side on their own: electron-log's `log.initialize()` does. A relative `filePath` or an id already registered throws `InvalidArgumentError`. A `service-worker` registration is kept, and returned by `getPreloadScripts()`, but never runs.

```ts
import { join } from 'node:path';
import { session } from 'bunmaska';

session.defaultSession.registerPreloadScript({
  type: 'frame',
  filePath: join(import.meta.dir, 'telemetry-preload.js'),
});
```

### `ses.unregisterPreloadScript(id)`

Removes the registration with that id. Windows already open keep the preload they started with.

### `ses.getPreloadScripts()`

Returns `PreloadScript[]` - copies of the registrations, each with its `type`, `id` and `filePath`.

### `ses.setPreloads(preloads)` / `ses.getPreloads()`

Electron's older form of the same thing, still called by libraries: `setPreloads` takes a list of absolute paths, replacing the last list, and those run before the registered ones. `getPreloads()` returns the list.

### `ses.getUserAgent()`

`getUserAgent(): string`

Returns the session's User-Agent: the one you set, else [`app.userAgentFallback`](/docs/api/app#appuseragentfallback), which is the engine's own until you set it. So Electron's append idiom keeps the engine's tokens:

```ts
import { session } from 'bunmaska';

const ses = session.defaultSession;
ses.setUserAgent(`${ses.getUserAgent()} MyApp/1.2`);
```

With the Blink engine the default is not known up front, so `getUserAgent()` returns `''` until you set one.

### `ses.setUserAgent(userAgent)`

`setUserAgent(userAgent: string): void`

Sets a process-wide default User-Agent. The important nuance: this is applied by every `BrowserWindow` created **after** this call, at construction time, before its first navigation. Windows that already exist keep their current User-Agent - to change a live one, use `webContents.setUserAgent(ua)`.

Note this is narrower than Electron's `setUserAgent(userAgent[, acceptLanguages])`: there is no `acceptLanguages` parameter.

```ts
import { app, BrowserWindow, session } from 'bunmaska';

app.whenReady().then(() => {
  // Set the default BEFORE creating windows that should use it.
  session.defaultSession.setUserAgent('MyApp/1.0 (compatible)');

  const win = new BrowserWindow({ width: 800, height: 600 });
  win.loadURL('https://example.com'); // request goes out with MyApp/1.0

  // Override a live window's UA directly on its web contents:
  win.webContents.setUserAgent('MyApp/1.0 (special page)');
});
```

### `ses.clearStorageData()`

`clearStorageData(): Promise<void>` _macOS, Linux, Windows_

Clears the default data store's website data and resolves when the clear completes.

This is the all-or-nothing form. Passing Electron's `options` argument (`origin` / `storages`) rejects with an `UnsupportedPlatformError` rather than quietly widening your careful little clear into a full wipe.

Platform notes on exactly _what_ gets cleared:

- **macOS** - clears **all** website data: cache, cookies, local and session storage, IndexedDB, and the rest. Open pages keep their in-memory resource cache until they reload.
- **Windows** - clears cookies and Cache API storage (`caches`), plus local storage, IndexedDB, service workers and the HTTP cache through WinCairo's removers for them. Those removers are not yet verified on a real Windows machine, and an engine that lacks them clears only cookies and `caches`. Session storage, which a window keeps only while it is open, is not cleared: WinCairo has no remover for it.
- **Blink engine** - rejects, for now.
- **Linux** - clears every website-data type the default `WebKitWebsiteDataManager` holds, including types a newer WebKitGTK adds, such as the origin-private file system (2.56).

```ts
import { session } from 'bunmaska';

async function signOut() {
  // Clears cookies, web storage and caches (see the Windows note above).
  await session.defaultSession.clearStorageData();
}
```

## Not in Bunmaska (yet)

The default session is deliberately minimal right now. Compared to Electron's `session` module, the following are **not** implemented:

- **`session.fromPartition()` / `session.fromPath()`** - no partitioned or path-based sessions; there is only `defaultSession`, and a named partition throws (see above).
- **`ses.clearStorageData(options)`** - the `origin` and `storages` scoping options reject with an `UnsupportedPlatformError`; only the unscoped clear exists. It works on every OS.
- **Cookie extras** - `cookies.get`/`set`/`remove` exist (macOS/Linux; Windows rejects), but not the `changed` event or set-details fields beyond the documented ones (`sameSite` cannot be set; macOS stores `lax`).
- **Cache (`ses.getCacheSize()`, `ses.clearCache()`)** - no granular cache inspection or HTTP-cache-only clear (use `clearStorageData()`, which clears the cache with everything else).
- **Proxy (`ses.setProxy()`, `ses.resolveProxy()`, `ses.forceReloadProxyConfig()`)** - no proxy configuration.
- **Network interception (`ses.webRequest`, `ses.protocol`, `ses.fetch()`)** - no request interception (`webRequest` throws), per-session protocols, or main-process fetch.
- **Permissions** - `setPermissionRequestHandler` is consulted for the camera and microphone on macOS only (every permission under Blink), and `setPermissionCheckHandler` never (see above); there is no `setDisplayMediaRequestHandler()`.
- **Device access (`ses.setDevicePermissionHandler()`, `ses.setBluetoothPairingHandler()`, `select-hid-device` / `select-serial-port` / `select-usb-device` events)** - not present.
- **Downloads (`ses.downloadURL()`, `ses.setDownloadPath()`, the `will-download` event)** - no download management.
- **Networking knobs (`ses.enableNetworkEmulation()`, `ses.setCertificateVerifyProc()`, `ses.setSSLConfig()`, `ses.resolveHost()`, `ses.allowNTLMCredentialsForDomains()`, `ses.preconnect()`, `ses.closeAllConnections()`)** - none implemented.
- **Extensions (`ses.loadExtension()`, the `extension-loaded` / `extension-ready` / `extension-unloaded` events)** - no extension support.
- **Spellcheck (`ses.setSpellCheckerLanguages()` and the `spellcheck-dictionary-*` events)** - not implemented.
- **`acceptLanguages` argument to `setUserAgent`** - only the User-Agent string is honored.
- **Events** - the `Session` class emits no events at all yet (no `will-download`, no device events, etc.).

If your app needs cookie CRUD (macOS/Linux), a custom User-Agent, and a storage-clearing button, the current surface covers it. Anything proxy-, permission-, or interception-shaped is still on the roadmap.
