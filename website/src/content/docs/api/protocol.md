---
title: "protocol"
description: "Register custom URL schemes (e.g. app://) and serve bytes for them from the main process. Serving works on macOS and Linux; engine-blocked on Windows."
order: 17
---

Register a custom URL scheme and serve its requests from the main process. A handler bound to a scheme like `app` is invoked for every request to that scheme and answers with a web `Response`, as in Electron, so bundled assets can come from `app://host/index.html` without standing up a real HTTP server.

In Bunmaska the public surface is a single module-level registry (there is no per-`session` `protocol` object yet). The registry API itself - `handle`, `unhandle`, `isProtocolHandled` and `getRegisteredSchemes` - exists on every platform, including Windows. What differs is **serving**: registered schemes are actually served to web views only on macOS (`WKURLSchemeHandler` via `setURLSchemeHandler:forURLScheme:`) and Linux (WebKitGTK's `webkit_web_context_register_uri_scheme`). On Windows serving is **engine-blocked** - the WinCairo WebKit2 C API exposes no custom-scheme-handler entry point, so a registered scheme such as `app://` will not serve there, and creating a window while schemes are registered logs a warning saying so. The [Blink engine](/docs/concepts/engine#the-blink-engine-experimental) on macOS does not serve them yet either, and logs the same kind of warning. Custom schemes must be registered **before** the window/web view that serves them is created - the native backends read the registered schemes at web-view creation and cannot add a scheme to a view that already exists.

> The handler takes Electron's shapes: it gets a web `Request` and returns a `Response` or a `Promise` of one. Bunmaska's older `{ data, mimeType }` answer still works.

## Methods

### `protocol.handle(scheme, handler)`

* `scheme` string - the scheme to serve, e.g. `app`. The bit before the `:` in a URL.
* `handler` Function\<`Response` | [ProtocolResponse](#types) | undefined | Promise\<...\>\>
  * `request` `Request` - the page's request: `url`, `method`, `headers`, and the body (`await request.text()`, `arrayBuffer()`, ...).

Registers `handler` to serve requests for `scheme`. The scheme is normalized (lowercased, trimmed, trailing `:` or `://` stripped), so `handle('APP://', ...)` and `handle('app', ...)` are the same registration. Re-registering a scheme **replaces** the previous handler.

Custom schemes only. `handle` throws `InvalidArgumentError` for a name outside the URL scheme grammar (a letter, then letters, digits, `+`, `-` or `.`) and for the schemes WebKit serves itself: `http`, `https`, `file`, `about`, `data`, `blob`, `ws`, `wss`, `javascript`, `ftp`, `applewebdata` and `webkit-fake-url`. That is a deviation from Electron, whose `protocol.handle('https', ...)` intercepts real web requests; WebKit offers no such hook (on macOS it even aborts the process), so pick a scheme of your own, like `app`.

The handler answers with a `Response` (or a `Promise` of one): its status, headers and body reach the page, so a `404`, CORS headers or a `206` range answer work. A `Response` without a `Content-Type` gets the type of its path's extension, else `text/html`. It may instead return a `ProtocolResponse` - `data` is the body (a `string` is UTF-8 encoded, a `Uint8Array` is served verbatim) and `mimeType` defaults to `text/html`. Returning `undefined` or `Response.error()` fails the request with a network error, so the page's `fetch` rejects; there is no `404` unless you return one. A handler that throws, or returns anything else, fails the request the same way, and that failure is logged.

```ts
import { join, normalize } from 'node:path';
import { app, protocol } from 'bunmaska';

const root = join(app.getAppPath(), 'dist');

// Register BEFORE creating the window that serves app://
protocol.handle('app', async (request) => {
  const { pathname } = new URL(request.url);
  // normalize() on the absolute path keeps `..` from climbing out of root.
  const file = Bun.file(join(root, normalize(pathname === '/' ? '/index.html' : pathname)));
  return (await file.exists()) ? new Response(file) : new Response('Not found', { status: 404 });
});

app.whenReady().then(() => {
  // ... new BrowserWindow(...) then loadURL('app://bundle/index.html')
});
```

### `protocol.unhandle(scheme)`

* `scheme` string

Removes the handler registered for `scheme`. No-op if the scheme was not registered.

```ts
import { protocol } from 'bunmaska';

protocol.unhandle('app');
```

### `protocol.isProtocolHandled(scheme)`

* `scheme` string

Returns `boolean` - whether `scheme` currently has a registered handler. The scheme is normalized before lookup.

```ts
import { protocol } from 'bunmaska';

protocol.handle('app', () => ({ data: 'ok' }));
protocol.isProtocolHandled('APP://'); // true
protocol.isProtocolHandled('other');  // false
```

### `protocol.getRegisteredSchemes()`

* Returns `string[]`

Every currently registered scheme, normalized. The native backends iterate this list at web-view creation to wire each scheme onto the platform web view (`setURLSchemeHandler:forURLScheme:` on macOS, `webkit_web_context_register_uri_scheme` on Linux; nothing to wire on Windows, where serving is engine-blocked). Useful in app code mainly to introspect what is registered.

```ts
import { protocol } from 'bunmaska';

protocol.handle('app', () => ({ data: 'ok' }));
protocol.handle('media', () => ({ data: new Uint8Array() }));
protocol.getRegisteredSchemes(); // ['app', 'media']
```

### `protocol.registerSchemesAsPrivileged(customSchemes)`

* `customSchemes` `CustomScheme[]` - `{ scheme, privileges? }`, as in Electron.

Accepted so Electron startup code (and helpers like `electron-serve`) runs, but the privileges are not applied: custom schemes keep the web view's defaults. The first call logs a warning. As in Electron, it throws when called after the app is ready, or with anything but an array.

## Types

Exported alongside `protocol` from `bunmaska`:

```ts
import type {
  CustomScheme,
  Privileges,
  ProtocolHandler,
  ProtocolRequest,
  ProtocolResponse,
} from 'bunmaska';

type CustomScheme = { scheme: string; privileges?: Privileges }; // registerSchemesAsPrivileged
// Privileges: Electron's flags (standard, secure, bypassCSP, supportFetchAPI, ...), accepted, not applied

type ProtocolRequest = Request; // Electron's GlobalRequest

type ProtocolResponse = {
  readonly data: string | Uint8Array; // string -> UTF-8; Uint8Array -> verbatim
  readonly mimeType?: string;         // defaults to 'text/html'
};

type ProtocolAnswer = Response | ProtocolResponse | undefined;

type ProtocolHandler = (request: ProtocolRequest) => ProtocolAnswer | Promise<ProtocolAnswer>;
```

`DEFAULT_MIME_TYPE` (`'text/html'`) - the value used when a handler omits `mimeType` - is exported from `bunmaska` itself; it is not a property of the `protocol` object.

## Not in Bunmaska (yet)

Bunmaska implements the modern `handle`/`unhandle`/`isProtocolHandled` core, without the privileged-scheme and interception machinery:

- **Streaming bodies** - a `Response` body is read whole before it is served, so serve large media with range answers (`206` + `Content-Range`) rather than one big body.
- **`net.fetch`** - there is no `net` module; Bun's own `fetch` (including `file:` URLs) or `new Response(Bun.file(path))` does the same job.
- **Intercepting built-in schemes** - Electron can `handle('https', ...)` or `handle('file', ...)`; Bunmaska refuses them (see `handle` above).
- **Scheme privileges** - `registerSchemesAsPrivileged` accepts `standard` / `secure` / `bypassCSP` / `supportFetchAPI` / `stream` / etc. but applies none of them. Schemes are served as-is by the platform web view.
- **Per-`session` protocol** - there is one global registry; no `session.protocol` / `ses.protocol.handle(...)` and no `partition` targeting. A custom scheme applies to the web views created after it is registered.
- **The deprecated register/intercept family** - `registerFileProtocol`, `registerBufferProtocol`, `registerStringProtocol`, `registerHttpProtocol`, `registerStreamProtocol`, their `intercept*` counterparts, plus `unregisterProtocol` / `uninterceptProtocol` / `isProtocolRegistered` / `isProtocolIntercepted`. Electron itself deprecated these in favor of `handle`, so they are unlikely to return.

Practical consequence: register every custom scheme up front, before any window exists.
