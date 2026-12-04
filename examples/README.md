# Bunmaska examples

Small, runnable apps demonstrating Bunmaska's API. Run any of them from the repo
root with `bun examples/<name>/main.ts`.

| Example | Shows |
| --- | --- |
| [hello-webview](./hello-webview) | The smallest real app: a window loading a URL. |
| [ipc-demo](./ipc-demo) | Secure IPC: an isolated `preload` exposes `window.api` over `contextBridge`, calling `ipcMain.handle`. |
| [window-controls](./window-controls) | `BrowserWindow` runtime setters: resizable, opacity, minimum size, center. |

These examples import Bunmaska via a relative path (`../../src/main`) because they
live inside the repo. In your own project you would `import { app, BrowserWindow }
from 'bunmaska'` instead (or alias `electron` to it and keep your imports); see
`bunx bunmaska init` for a scaffold.

> Note on preloads: a preload script runs in an isolated world on macOS and Linux
> (on Windows it shares the page's world). It is bundled before injection, so you
> can `import` modules; just keep it browser code (no Node APIs) and take
> `contextBridge` and `ipcRenderer` from `require('electron')`, as an Electron
> preload does. See `ipc-demo/preload.js`.
