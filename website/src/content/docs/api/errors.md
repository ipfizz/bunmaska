---
title: "Errors & platform helpers"
description: "What bunmaska exports for error handling and platform checks: the BunmaskaError family, currentPlatform / isSupported, BUNMASKA_VERSION, and the option types."
order: 25
---

Process: Main

Beyond the Electron-shaped modules, the `bunmaska` barrel exports a small set of helpers you will reach for when an API throws or when you branch per platform. None of these exist in Electron; they are Bunmaska's own.

## Errors

Errors from Bunmaska's own contracts are a `BunmaskaError`. Branch on `instanceof` and on the stable `code` field, never on message text.

A few throws are deliberately something else, mostly where Electron itself throws a plain type:

- `TypeError` - `Object has been destroyed` from a closed window or its `webContents` (as in Electron), a malformed `webContents.sendInputEvent` event, and a value the preload's `ipcRenderer` or a `contextBridge` call cannot copy (`An object could not be cloned`: a function, a symbol, a `WeakMap`, a circular structure). The same value throws `InvalidArgumentError` from main's `webContents.send` and `event.reply`, and a `BunmaskaError` from `exposeInMainWorld`.
- `Error` - everything `autoUpdater` throws or rejects with; a failed `loadURL` or `loadFile`, whose `code` is Chromium's net error name (`ERR_ABORTED`, `ERR_NAME_NOT_RESOLVED`, ...) with its `errno` and `url`, as in Electron, not a Bunmaska code; a rejected `executeJavaScript`; and a second `ipcMain.handle` for one channel.

| Class | `code` | Thrown when |
| --- | --- | --- |
| `BunmaskaError` | `undefined` on the base class | Base class for everything below. Also thrown on its own, with no `code`: `safeStorage` without a keyring, `ipcRenderer` or `contextBridge` used outside a preload, `screen` with no display. |
| `UnsupportedPlatformError` | `ERR_UNSUPPORTED_PLATFORM` | An API is called on a platform that does not support it (e.g. `sendInputEvent` off Windows). |
| `InvalidArgumentError` | `ERR_INVALID_ARGUMENT` | An argument violates a documented contract - an unknown `app.getPath` name, a relative `app.setPath`, `protocol.handle` on a built-in scheme, a zoom factor that is not above `0`, a relative `registerPreloadScript` path. |
| `FFIError` | `ERR_FFI` | A native library or symbol cannot be loaded or resolved through `bun:ffi`. |
| `BunmaskaError` | `ERR_NOT_SUPPORTED` | An Electron API Bunmaska does not have: using a module it lacks (the import itself works), `ipcRenderer.sendSync`, and hooks it cannot honor. The message names the API. |
| `BunmaskaError` | `ERR_BUN_VERSION` | The app was started on a Bun older than the one Bunmaska needs (`bun upgrade` fixes it). Thrown as Bunmaska loads. |
| `BunmaskaError` | `ERR_ENGINE_MISSING` | The app is pinned to a [Blink engine](/docs/concepts/engine#the-blink-engine-experimental) that is not installed, or that cannot run on this machine. The `ERR_BLINK_*` codes report a Blink engine that fails to start. |

```ts
import { app, InvalidArgumentError, UnsupportedPlatformError } from 'bunmaska';

try {
  app.getPath('nope');
} catch (err) {
  if (err instanceof InvalidArgumentError) console.error(err.code, err.message);
}
```

## Warnings

Some calls do not throw but tell you they did nothing useful - `openDevTools` on Windows, a remote page a Blink window refuses, a custom scheme Windows cannot serve. Those warnings (and errors Bunmaska catches for you, such as a failing `ipcMain.handle` handler) go to stderr, prefixed `[bunmaska:<module>]`. When a page says "logs a warning", that line is what it means.

A packaged app started from Finder, the Dock or the Start menu has no terminal, so nobody sees stderr. Send the records to your own log with `setLogSink`, a Bunmaska extension; `setLogLevel('info')` lowers the threshold from the default `warn`:

```ts
import { setLogSink } from 'bunmaska';
import log from 'electron-log';

setLogSink(({ namespace, level, message, detail }) =>
  log[level](`[bunmaska:${namespace}] ${message}`, detail ?? ''),
);
```

## Uncaught exceptions

As in Electron, an exception nothing catches in the main process does not take the app down. Once the app has started, Bunmaska logs it and shows an error box ("A JavaScript error occurred in the main process", stack included), and the app keeps running, slightly embarrassed. That covers a throw from a menu click, a tray click, a global shortcut or an `ipcMain.on` listener too: Bunmaska rethrows those on a clean stack rather than letting them unwind into native code. Register your own `process.on('uncaughtException', ...)` listener and Bunmaska steps aside and lets you handle it.

A promise rejection nothing handles is logged (`Unhandled promise rejection`) without an error box, and the app keeps running, as Electron's does; Bun alone would exit. A `process.on('unhandledRejection', ...)` listener of your own takes it over.

## Platform checks

- `currentPlatform()` - returns `'macos' | 'linux' | 'windows'` (the `Platform` type is exported too).
- `isSupported(platform)` - `true` for the platforms Bunmaska runs on.
- `BUNMASKA_VERSION` - the framework version string, for logs and about panels.

```ts
import { currentPlatform, isSupported, BUNMASKA_VERSION } from 'bunmaska';

console.log(`bunmaska ${BUNMASKA_VERSION} on ${currentPlatform()}`, isSupported(currentPlatform()));
```

## Option types

The option shapes the main-process APIs take are exported for your own signatures: `WebPreferences` (the `BrowserWindow` `webPreferences` bag), `LoadFileOptions` (`webContents.loadFile`), `MenuPopupOptions` (`menu.popup`), and `MouseInputEvent` / `KeyboardInputEvent` (`webContents.sendInputEvent`). Electron's names for them are exported too, so typed Electron code compiles after the swap: `BrowserWindowConstructorOptions`, `MenuItemConstructorOptions`, `PopupOptions`, `Rectangle`, `HandlerDetails`, `FileFilter` and the dialogs' `OpenDialogReturnValue`, `SaveDialogReturnValue` and `MessageBoxReturnValue`. IPC listener and handler arguments are typed `any`, as Electron types them, so `(event, a: number) => ...` compiles.

```ts
import type { MenuPopupOptions, WebPreferences } from 'bunmaska';
```
