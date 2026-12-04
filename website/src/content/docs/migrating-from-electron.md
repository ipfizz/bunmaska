---
title: Migrating from Electron
description: "Move an Electron app to bunmaska by aliasing the electron package. What changes, the real gaps with a workaround for each, and the apps we ran this way."
seoTitle: "Migrate from Electron to bunmaska"
order: 1
---

Most Electron apps move by changing one line in `package.json`. This page says what changes when you do, which gaps you will hit and what to do about each, and which real apps we ran this way. The method-by-method detail lives on the [parity matrix](/docs/migrating/parity).

## Swap the dependency

Alias the `electron` package to Bunmaska:

```json
{
  "dependencies": {
    "electron": "npm:bunmaska"
  }
}
```

With Bun that is `bun add electron@npm:bunmaska` (put a version after `bunmaska@` to pin one). Now every `import ... from 'electron'`, `import electron from 'electron'` and `require('electron')` gets Bunmaska, in the main process and in preloads, and `electron/package.json` resolves for the tools that read it.

Then start the app with `bunmaska .` instead of `electron .`: it runs the `main` in your `package.json`, as Electron does. `bunmaska dev` runs the same app and restarts it when you edit a file. In a project the command lives in `node_modules`, so type `bunx bunmaska .` or put it in a package script.

Every Electron module name imports. One Bunmaska lacks (say `netLog` or `ShareMenu`) still links, so code that only reaches it on some platforms runs; using it throws a `BunmaskaError` with code `ERR_NOT_SUPPORTED` that names the module and, for one left out by design, what to use instead. You find the gaps in the first five minutes, not in production.

### Build tools

- **electron-vite** builds under the alias, but it picks its build targets from Electron's major version, and the alias hands it Bunmaska's `0.x`, so it stops with `build.target option is required`. Tell it the Electron line Bunmaska follows: `ELECTRON_MAJOR_VER=45 electron-vite build`, then `bunmaska .`.
- **Vite with `vite-plugin-electron`** builds as it is.
- **Anything that launches the Electron binary** (`electron-vite dev` and `preview`, `electron-forge start`) cannot work, because the alias removes that binary. Use `bunmaska dev` instead.
- **Packaging** is [`bunmaska build`](/docs/building), not electron-builder or Forge, which would package Electron itself.

### Or change your imports

```ts
// Before
import { app, BrowserWindow, ipcMain } from "electron";

// After
import { app, BrowserWindow, ipcMain } from "bunmaska";
```

`bunmaska/electron` is the same surface. The alias is the better route: preloads and libraries that `require('electron')` themselves keep working without edits.

## What changes

- **The main process runs on Bun.** Your Node code runs on Bun's Node compatibility, and native addons load where Bun can load them (todometer's `better-sqlite3` does). Try yours with `bun -e "require('the-addon')"`. `process.versions.electron` is `45.0.0`, the Electron API line Bunmaska follows, and `process.type`, `process.resourcesPath`, `process.defaultApp` and Electron's info functions (`process.getSystemVersion()`, `getSystemMemoryInfo()`, `getCPUUsage()` and the rest) are there too.
- **Pages render on WebKit, not Chromium.** `process.versions.chrome` is `undefined` (Electron's own minimal-repro prints "Chromium undefined"), Chromium-only web APIs are missing (see the gaps below), and rendering quirks are Safari's, not Chrome's. Only the opt-in [Blink engine](/docs/concepts/engine#the-blink-engine-experimental) on macOS renders with Chromium, and only in development.
- **Every preload is sandboxed**, as Electron's are by default since Electron 20. `require('electron')` and `import ... from 'electron'` get Bunmaska's renderer modules, the preload is bundled first, so its own imports of local files work, and it sees Electron's sandboxed `process` (`platform`, `versions`, `contextIsolated`, ...), whose `process.once('loaded', ...)` runs after the preload and before the page. A preload that throws or cannot be read or bundled is logged on main's stderr as `Unable to load preload script <path>: ...` and the window opens without it, as in Electron. Frame preloads registered on the session (`session.registerPreloadScript`, `setPreloads`) run in every window before its own, which is what electron-log's `log.initialize()` uses. `bunmaska build` pre-bundles every script whose path contains `preload`; list any other in `bunmaska.config.ts` under `preload`. See [Building](/docs/building#what-ships-with-the-executable).
- **IPC copies values with Electron's structured-clone rules**, so a `Date`, `Map`, `Set`, `bigint` or `Uint8Array` arrives as itself, in both directions and through `webContents.send` too. `ipcMain` is an `EventEmitter`, and a failed `invoke` rejects with Electron's `Error invoking remote method '<channel>': ...`.
- **`contextBridge` follows Electron's rules:** calls are synchronous, callbacks and promises cross in both directions, and nested objects keep their functions.
- **Packaged paths work as Electron's do:** `loadFile('index.html')` and relative preload paths resolve against `app.getAppPath()`, `path.join(__dirname, 'preload.js')` finds the shipped copy, and `app.isPackaged ? process.resourcesPath : __dirname` works. Only what sits beside or below your entry ships; see [Paths in a packaged app](/docs/building#paths-in-a-packaged-app). A `loadFile` page may load other `file://` URLs, so a Vite build's `<script type="module">` runs.
- **Clipboard reads return a Promise:** `await clipboard.readText()`. GTK 4 can only read the clipboard asynchronously, and Bunmaska keeps one API on every OS.
- **Startup calls that mean nothing on WebKit are accepted and warn once**, such as `app.commandLine.appendSwitch` and `app.disableHardwareAcceleration()`, so your startup code runs. The [parity page](/docs/migrating/parity#accepted-but-ignored-or-refused) lists them.
- **On macOS, a message box with no visible window pauses the main process** until the user answers it: timers, IPC and signal handlers wait. Electron keeps running. Pass a visible window, and the box opens as a sheet on it, which does not block.
- **On Windows the preload shares the page's JavaScript world**, as Electron with `contextIsolation: false`. `contextBridge` still works, but a script on the page can reach what the preload sets up, so load only content you trust there.

## The gaps, and what to do instead

| Gap | What happens | Do this instead |
| --- | --- | --- |
| Node in the page (`nodeIntegration: true`, `contextIsolation: false`, `@electron/remote`) | Ignored, with a warning: pages never get `require` or Node | Move the Node work into main behind `ipcMain.handle`, and expose a function for it from a preload with `contextBridge` |
| Node in a preload (`sandbox: false` preloads that use `fs`, `child_process` or Node-only packages) | The preload fails to bundle or throws as it runs; either is logged on main's stderr, and the window opens anyway | The same move: do it in main and call it over IPC |
| `ipcRenderer.sendSync` | Throws | Use `invoke`. For a value the page reads synchronously, fetch it once in the preload with `invoke` and expose a function that returns it: `contextBridge` calls are synchronous |
| `session.webRequest` | Reading it throws `ERR_NOT_SUPPORTED` | Set a Content-Security-Policy with a `<meta>` tag, serve your own files through [`protocol.handle`](/docs/api/protocol) to control their headers, and make requests that need credentials from main with `fetch` |
| Session partitions (`partition`, `session.fromPartition('persist:...')`) | A named partition throws rather than share the one session's cookies | Use `session.defaultSession` and keep per-account state in your app |
| DOM elements and `Blob`s through `contextBridge` | Arrive as empty objects | Pass an id, a selector or the data (`await blob.arrayBuffer()`) |
| Circular structures over IPC or `contextBridge` | Refused with a `TypeError`, where Electron rebuilds them | Send a tree, or ids that point into one |
| Chromium-only web APIs (Web Serial, WebHID, WebUSB, Web Bluetooth, Chrome extensions) | Not in WebKit | Do device access in main, through a [native module](/docs/native-modules/overview) or a Node package, and cross IPC. The experimental [Blink engine](/docs/concepts/engine#the-blink-engine-experimental) on macOS is Chromium, but these device APIs are untested there |
| A frameless window's drag region declared only as `-webkit-app-region: drag` | Does not drag: WebKit drops the Chromium property | Add `--app-region: drag` beside it, see [frameless windows](/docs/concepts/frameless-windows) |
| Several views in one window (`BrowserView`, `WebContentsView`, the `<webview>` tag) | Not available | One `BrowserWindow` per web view; `window.open` popups are real windows |
| `net`, `utilityProcess` | Throw `ERR_NOT_SUPPORTED` | `fetch` in main; `Bun.spawn` or a `Worker` |
| Squirrel, update.electronjs.org and `electron-updater` feeds | Not read | Bunmaska's own signed feed: see [autoUpdater](/docs/api/auto-updater) |

Device code that already lives in the main process maps over almost unchanged, and [Bunmaska's buildless native modules](/docs/native-modules/overview) are arguably cleaner than `node-serialport`: no `node-gyp`, no `electron-rebuild`, no per-arch prebuilds.

## Tested with real apps

We ran these on macOS with Bunmaska aliased as `electron`:

- [Electron's minimal-repro](https://github.com/electron/minimal-repro) runs unchanged.
- [electron-react-boilerplate](https://github.com/electron-react-boilerplate/electron-react-boilerplate) runs, built with `ELECTRON_MAJOR_VER=45 electron-vite build`.
- [todometer](https://github.com/cassidoo/todometer) runs fully, including its `better-sqlite3` storage behind IPC.
- [The electron-vite React template](https://github.com/electron-vite/electron-vite-react) runs.
- [Electron Forge's Vite template](https://www.electronforge.io/templates/vite) runs. Forge's own Vite build (the first step of `electron-forge package`) needs the real `electron` package, so build with it installed, then alias it and start with `bunmaska .`.
- [Stretchly](https://github.com/hovancik/stretchly) runs its main process, but its preloads call Node (`fs`, `shell`) under `sandbox: false`, which Bunmaska's sandboxed preloads cannot, so its windows need those calls moved to main.
- [Markdownify](https://github.com/amitmerchant1990/electron-markdownify) needs `nodeIntegration`, so its renderer has to move its Node use behind a preload first.

> The honest framing: Bunmaska is drop-in for apps that already follow Electron's security defaults, with sandboxed preloads and context isolation. An app that leans on Node in the page, `BrowserView`, sync IPC, `webRequest` or Web Serial needs an *architecture change*, not a recompile.
