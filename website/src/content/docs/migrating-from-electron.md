---
title: Migrating from Electron
description: "Move an Electron app to bunmaska by changing your imports. What maps one-to-one, what differs, and the drop-in electron shim that errors honestly."
seoTitle: "Migrate from Electron to bunmaska"
order: 1
---

Bunmaska is drop-in **for the core module set**. Most apps that live inside `app` / `BrowserWindow` / `ipcMain` / `Menu` / `dialog` / `clipboard` / `shell` / `Tray` map across with an import change. The long tail is a different story - and we'll be honest about which is which.

## Swap the dependency

The quickest port changes no code at all. Alias the `electron` package to Bunmaska, and every `import ... from 'electron'` and `require('electron')` in your main process gets Bunmaska:

```json
{
  "dependencies": {
    "electron": "npm:bunmaska"
  }
}
```

With Bun that is `bun add electron@npm:bunmaska`. Named imports, `import electron from 'electron'` and `const { app, BrowserWindow } = require('electron')` all work. Start the app with `bunmaska dev` (or `bun main.ts`) instead of the `electron` command.

## Or change your imports

```ts
// Before
import { app, BrowserWindow, ipcMain } from "electron";

// After
import { app, BrowserWindow, ipcMain } from "bunmaska";
```

`bunmaska/electron` is the same surface, for code that already imports it.

Either way, every Electron module name is there. A module Bunmaska lacks (say `netLog` or `systemPreferences`) still imports, so code that only reaches it on some platforms runs. Using it throws a `BunmaskaError` with code `ERR_NOT_SUPPORTED` that names the module and, for one that is out of scope by design, what to use instead. You find the gaps in the first five minutes, not in production.

## Keep your preloads

A preload written for Electron's sandbox (the default since Electron 20) runs unchanged. `require('electron')` or `import { contextBridge, ipcRenderer } from 'electron'` gets Bunmaska's renderer modules, and the preload sees the same small `process` Electron gives a sandboxed one (`platform`, `versions`, `contextIsolated`, ...). Every preload is bundled before it runs, so its own `require`/`import` of local files works too; Node built-ins like `fs` do not, just as under Electron's sandbox. IPC values are copied with Electron's structured-clone rules, so a `Date`, `Map` or `Uint8Array` arrives as itself.

`bunmaska build` pre-bundles every script whose path contains `preload`; list any other in `bunmaska.config.ts` under `preload`. See [Building](/docs/building#what-ships-beside-the-executable).

## Keep your paths

Electron's packaged-app idioms work after `bunmaska build`, however the app is launched: `loadFile('index.html')` and relative preload paths resolve against `app.getAppPath()`, `path.join(__dirname, 'preload.js')` finds the shipped copy, and `process.resourcesPath` is the folder your files ship to, so `app.isPackaged ? process.resourcesPath : __dirname` works. Main also sees `process.type === 'browser'`, `process.versions.electron` (`45.0.0`, the Electron API level Bunmaska targets), `process.defaultApp` in development, and a packaged `process.argv` of `[executable, ...args]`. Only what sits beside or below your entry ships; see [Paths in a packaged app](/docs/building#paths-in-a-packaged-app).

## What ports cleanly

Windows, web contents, IPC, context isolation (macOS and Linux), menus, dialogs, clipboard (incl. images), tray, protocol handlers, power monitoring, `safeStorage`, `nativeImage`, `nativeTheme`, `globalShortcut`, notifications, screen info - across macOS, Linux, and Windows. A handful of cells differ per platform (e.g. custom protocols and `printToPDF`/`capturePage` are engine-blocked on Windows); see the [parity matrix](/docs/migrating/parity) for method-level detail.

## What needs real work

- **`BrowserView` / `WebContentsView`** - Bunmaska is single-process; these aren't available.
- **Synchronous IPC** (`ipcRenderer.sendSync`) - there is no synchronous channel to main, so it throws. Move to `invoke`.
- **The Chromium-internal surface** - `desktopCapturer`, `net`/`netLog`, `webRequest`/proxy, `crashReporter`, `contentTracing`, extensions. Out of scope by design.

## The one migration detail that bites

**Web Serial, WebHID, and WebUSB are Chromium-only.** System WebKit does not expose `navigator.serial` / `.hid` / `.usb`. If your Electron app does device access from the **renderer**, that code is **not** drop-in - it must move to the main process and cross IPC.

The upside: device access in the main process via [Bunmaska's buildless native modules](/docs/native-modules/overview) is arguably *cleaner* than `node-serialport` - no `node-gyp`, no `electron-rebuild`, no per-arch prebuilds. An Electron app that already does serial in the main process maps over almost unchanged.

> The honest framing: Bunmaska is "drop-in if you live inside the core module set." If you lean on `BrowserView`, sync IPC, `webRequest`, Web Serial, or an N-API addon, expect an *architecture change*, not a recompile.
