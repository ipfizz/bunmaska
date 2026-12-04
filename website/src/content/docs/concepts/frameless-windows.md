---
title: Frameless Windows & Custom Title Bars
description: Drop the OS title bar and draw your own - a draggable region and window controls, the Electron way, with one cross-platform CSS convention.
order: 4
---

Want your own title bar instead of the OS one? Open a **frameless** window and draw the bar in HTML. As in Electron, CSS marks the part that drags the window, and the buttons ask the main process, over IPC, to minimize, maximize or close it.

## A frameless window

```ts
import { join } from 'node:path';
import { app, BrowserWindow } from 'bunmaska';

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 320,
    height: 480,
    frame: false, // <- no OS title bar; you draw your own
    webPreferences: { preload: join(import.meta.dir, 'preload.js') },
  });
  win.loadFile('index.html');
});
```

`frame: false` removes the native title bar and borders, giving you the full client area to render into.

## Make a region draggable: `--app-region`

Electron marks a draggable region with the `-webkit-app-region: drag` CSS property. WKWebView on macOS and WebKitGTK on Linux drop that Chromium property while they parse the page, so Bunmaska reads a CSS **custom property** instead, which every engine keeps. Declare both, and one stylesheet works in Electron and in Bunmaska:

```css
.titlebar        { -webkit-app-region: drag;    --app-region: drag; }     /* drag the window from here   */
.titlebar button { -webkit-app-region: no-drag; --app-region: no-drag; }  /* ...but not from the buttons */
```

Custom properties inherit, so set `--app-region: drag` on the bar and `--app-region: no-drag` on the controls inside it - exactly the cascade you'd get from Electron's app-region. A left-button press anywhere in a `drag` region starts a native window move: on Windows the system move loop (edge-snap, shake-to-minimise and all), on macOS the window server's own drag (`performWindowDragWithEvent:`), on Linux the window manager's (`gdk_toplevel_begin_move`). The [Blink engine](/docs/concepts/engine#the-blink-engine-experimental) drags the same way. macOS and Linux report the press from Bunmaska's isolated world, so page scripts never get a handle to it. A press on a drag region does not start a text selection there.

On Linux and Windows a resizable frameless window also resizes from its edges, as Electron's does: a press within 5 px of the window's border (16 px along it at a corner) starts the window manager's resize from that edge (on Windows the system's own, with snap). The page still sees that press. The cursor does not change over the border. On Windows a double-click on a drag region maximizes or restores the window, as on a title bar, and a maximized frameless window stops at the taskbar.

> A page that declares only `-webkit-app-region` does not drag in Bunmaska, on any engine: `--app-region` is the property it reads. A framed window ignores both, as Electron ignores drag regions there.

## Window controls

Wire the buttons the way Electron apps do. The preload exposes a few functions, and main acts on the window whose page sent the message:

```js
// preload.js
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('windowControls', {
  minimize: () => ipcRenderer.send('window:minimize'),
  toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
  close: () => ipcRenderer.send('window:close'),
});
```

```ts
// main process
import { BrowserWindow, ipcMain } from 'bunmaska';

const windowOf = (event) => BrowserWindow.fromWebContents(event.sender);

ipcMain.on('window:minimize', (event) => windowOf(event)?.minimize());
ipcMain.on('window:toggle-maximize', (event) => {
  const win = windowOf(event);
  if (win?.isMaximized()) win.unmaximize();
  else win?.maximize();
});
ipcMain.on('window:close', (event) => windowOf(event)?.close());
```

A minimal custom title bar:

```html
<div class="titlebar">
  <span class="title">My App</span>
  <button onclick="windowControls.minimize()">-</button>
  <button onclick="windowControls.toggleMaximize()">▢</button>
  <button onclick="windowControls.close()">✕</button>
</div>
<style>
  .titlebar { -webkit-app-region: drag; --app-region: drag; display: flex; align-items: center; height: 36px; }
  .titlebar button { -webkit-app-region: no-drag; --app-region: no-drag; }
</style>
```

`close()` runs the window's `close` listeners first, so an unsaved-changes prompt still gets its say.

## Platform support

| | Frameless (`frame: false`) | Drag (`--app-region`) |
| --- | :---: | :---: |
| **macOS** | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> |
| **Linux** | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> |
| **Windows** | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> |

The window controls are ordinary `BrowserWindow` methods, so they work wherever those do; see the [parity matrix](/docs/migrating/parity#browserwindow) for the per-OS detail.
