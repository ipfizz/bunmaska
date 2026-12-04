---
title: IPC & Context Bridge
description: "The main/renderer bridge in bunmaska: ipcMain, ipcRenderer, the context bridge, and preload - Electron-shaped IPC with context isolation on system WebKit."
seoTitle: "IPC and context isolation in bunmaska"
order: 1
---

Bunmaska's IPC mirrors Electron's. The main process exposes handlers; a preload script bridges a safe surface to the page; the page calls it. No remote module, no `nodeIntegration` foot-gun - context isolation is on, in a dedicated isolated world on macOS and Linux (Windows caveats below).

## Main process: handle requests

```ts
import { ipcMain } from "bunmaska";

ipcMain.handle("dialog:open", async () => {
  // ...do privileged work...
  return "/Users/you/Documents/report.pdf";
});

ipcMain.handle("add", (_event, a: number, b: number) => a + b);
```

## Preload: expose a safe surface

The preload runs in an **isolated world** (macOS and Linux) in each window's top frame. Write it as you would for Electron's sandbox: `require('electron')` (or `import ... from 'electron'`) gives it `contextBridge`, `ipcRenderer` and `webFrame`, and it sees the same small `process` a sandboxed Electron preload gets (`platform`, `arch`, `versions`, `contextIsolated` (`false` on Windows), `sandboxed`, `type: 'renderer'`, an empty `env` and `argv`), with Electron's `process.once('loaded', ...)`, which runs after the preload and before the page's scripts - but no Node APIs. Every preload is **bundled before injection**, so it may also `require` or `import` its own files. A preload that throws, or cannot be read or bundled, is logged on main's stderr (`Unable to load preload script <path>: ...`) and the window opens without it, as in Electron.

```js
// preload.js
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  add: (a, b) => ipcRenderer.invoke("add", a, b),
  openDialog: () => ipcRenderer.invoke("dialog:open"),
});
```

## Renderer: call it

```js
const sum = await window.api.add(20, 22); // 42
const path = await window.api.openDialog();
```

On macOS and Linux the page can reach `window.api`, but it cannot reach the bridge internals, Bun, or the main process directly. The *shape* is Electron's `contextIsolation: true`; the *guarantee* is weaker, and we'd rather you know exactly how:

- On **macOS and Linux** the preload really does run in a separate JS world (`WKContentWorld` / a WebKitGTK named world), so the page cannot see preload globals. But the transport between the worlds is a shared-DOM `CustomEvent` channel, not Electron's V8-level boundary - a hostile page can observe those events and forge requests to the API you exposed. Treat the bridge as a way to keep your API surface small and deliberate, not as a wall a malicious page cannot see through.
- On **Windows** (WinCairo) there is no isolated-world API at all yet, so the preload runs in the **page world** - the page shares a global scope with it, `__bunmaska` included, so any page script can `invoke` any `ipcMain` handler. Don't rely on world isolation as a security boundary there: the page can also forge `event.senderFrame`, so keep foreign pages out with `will-navigate`.

On every platform the preload runs again in each page the window navigates to, as in Electron, so the API you expose goes with it. If a window may reach content you do not control, refuse foreign pages with [`will-navigate`](/docs/api/web-contents#event-will-navigate) and check [`event.senderFrame.origin`](/docs/api/ipc-main#properties) in the handlers that matter.

What crosses the bridge, on every platform:

- **Synchronous calls, as in Electron.** An exposed function returns its result to the page directly; one that returns a Promise (anything built on `invoke`) gives the page a Promise. There is no timeout. `ipcRenderer.sendSync` still throws: porting it means `invoke`.
- **Functions both ways.** A callback the page passes to the preload works when the preload calls it later, so Electron's `onSomething(callback)` pattern runs unchanged, and nested objects keep their functions. Errors cross as `Error` objects with their name and message.
- **Copies for everything else.** Other values are copied with structured-clone rules, so a `Date`, `Map` or typed array survives the page-to-preload and preload-to-main hops alike. A function crosses only the first hop, as a proxy; IPC to main refuses it, as Electron's does. A circular structure or a symbol throws, and DOM elements and `Blob`s arrive as empty objects, so pass their data instead.
- **Snapshot semantics for values.** The exposed object is copied and frozen into the page once, at expose time; later mutations on the preload side are not reflected.

## Why a context bridge at all?

Because your renderer loads web content, and web content should not have a direct line to the operating system. The bridge is the airlock: you decide precisely which functions cross it, and everything else stays sealed off in the main process. On macOS and Linux that holds regardless of the DOM-channel caveats above - the page can only ever call what you chose to expose. On Windows the airlock has a side door (the shared page world), so there the `ipcMain` handlers themselves are the boundary.
