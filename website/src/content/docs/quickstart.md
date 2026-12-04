---
title: Quickstart
description: From zero to a real native window in about ninety seconds. The other steps are optional, and so is your patience.
order: 4
---

## Scaffold a project

```sh
bunx bunmaska init my-app
cd my-app
bun install
```

`bunx` runs the CLI without installing anything globally. This writes a runnable starter: a main process, a preload, a renderer, a `bunmaska.config.ts`, and a `package.json` that depends on `bunmaska` and has `dev`, `start` and `build` scripts.

## Run it

```sh
bun run dev
```

A real native window opens, rendered by the system WebKit. No 150 MB of Chromium in sight. Edit a file and it reloads.

## The smallest real app

If you'd rather start from nothing, this is the whole thing:

```ts
// src/main.ts
import { app, BrowserWindow } from "bunmaska";

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 960, height: 720, title: "Hello Bunmaska" });
  win.loadURL("https://example.com");
});
```

Run it with `bun run src/main.ts` (or `bunx bunmaska run src/main.ts`). A window appears. We are as surprised as you are.

## Wire up IPC

The Electron pattern you already know works unchanged:

```ts
// main process
import { ipcMain } from "bunmaska";
ipcMain.handle("add", (_event, a, b) => a + b);
```

```js
// preload.js (isolated world, bundled before injection - imports work)
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  add: (a, b) => ipcRenderer.invoke("add", a, b),
});
```

Now `window.api.add(20, 22)` resolves to `42`, round-tripped through real WebKit in a dedicated isolated world on macOS and Linux - Electron's `contextIsolation: true` shape. The honest per-platform fine print lives in [IPC & Context Bridge](/docs/concepts/ipc).

## Ship it

```sh
bun run build                 # .app on macOS, AppDir + .deb on Linux, into out/
bunx bunmaska build --dmg     # macOS: a disk image too
```

Shipping updates as well? Make a signing key once with `bunx bunmaska keygen`, then build with `bunx bunmaska build --update --update-key <the private key path it printed>`. A feed built without the key is unsigned, and installed apps refuse it; the whole flow is in [Auto-updates](/docs/building#auto-updates).

That's the loop: `init > dev > build`. Tell your laptop fan it can sit this one out.
