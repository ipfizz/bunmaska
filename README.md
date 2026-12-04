<p align="center">
  <img src="assets/logo.png" width="140" alt="bunmaska - electron minus chromium, powered by bun and webkit">
</p>

<p align="center">
  <em>electron minus chromium, powered by bun and webkit 🚀</em>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/bunmaska"><img src="https://img.shields.io/npm/v/bunmaska?style=flat-square&color=e0a019&label=npm" alt="npm"></a>
  <a href="https://github.com/ipfizz/bunmaska/stargazers"><img src="https://img.shields.io/github/stars/ipfizz/bunmaska?style=flat-square&color=e0a019&label=stars" alt="Stars"></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-555?style=flat-square" alt="Platforms">
  <img src="https://img.shields.io/badge/Chromium-none-2f7d4f?style=flat-square" alt="No Chromium">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-555?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <strong>Same APIs. 23MB downloads. Zero native builds.</strong><br>
  <sub>No bundled Chromium. Native modules that are just <code>.ts</code> files. It's pre-1.0, and it says so.</sub>
</p>

<p align="center">
  <a href="https://bunmaska.org">Website</a> &middot;
  <a href="https://bunmaska.org/docs/introduction">Docs</a> &middot;
  <a href="https://bunmaska.org/docs/migrating/parity">API parity</a> &middot;
  <a href="https://bunmaska.org/roadmap">Roadmap</a>
</p>

---

**Bunmaska** is a **drop-in Electron replacement** powered by [Bun](https://bun.sh) and WebKit - an **Electron alternative without bundled Chromium**. You keep writing against the APIs you already know - `app`, `BrowserWindow`, `ipcMain`, `ipcRenderer`, `Menu`, `dialog`, `clipboard`, `webContents` - and we swap the heavy parts underneath: the runtime becomes Bun instead of Node, and the renderer becomes WebKit. All of it is pure `bun:ffi`, with **no native build step**: nothing to compile when you install it.

## Before / after

Alias the package. Keep your app.

```jsonc
// package.json
"dependencies": {
  "electron": "npm:bunmaska"   // was: "electron": "^45.0.0"
}
```

Your `import { app, BrowserWindow } from 'electron'` and `require('electron')` now get Bunmaska, preloads included, and `bunmaska .` starts the app. Or change the imports yourself:

```ts
import { app, BrowserWindow } from 'bunmaska';

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 1024, height: 768 });
  win.loadURL('https://example.com');
});
```

For an app that follows Electron's security defaults (sandboxed preloads, context isolation), that's most of the migration; the [migration guide](https://bunmaska.org/docs/migrating-from-electron) covers the rest. The difference is what you *don't* ship: no second copy of Chromium baked into every build, so your app is a fraction of the size, your users stop getting browser CVEs that have nothing to do with your code, and your update is your code - not a browser. The smaller, faster apps are a side effect, not the pitch. [We measured it, though](https://bunmaska.org/docs/why-bunmaska) - we're allergic to lying in README files.

## How it works

Most "lighter Electron" projects are just better at gzipping. Anyone can gzip a binary. Bunmaska does something structurally different:

1. **The runtime is Bun**, not Node - millisecond startup, TypeScript runs natively, no transpile step.
2. **The renderer is the system's WebKit** - `WKWebView` on macOS, WebKitGTK on Linux - not a second browser bundled into every app.
3. **The bridge is pure `bun:ffi`** - no native build step, no prebuilt binaries, zero runtime dependencies, no postinstall. Dozens of system libraries wired from TypeScript, with no compiler to install.
4. **The API is Electron-shaped** - same module names and shapes, so migrating is mostly aliasing one package.
5. **The engine is a choice, not a tax** - system WebKit by default, or [pin an exact build](https://bunmaska.org/docs/concepts/engine) when you need byte-for-byte consistency. No Chromium ships with your app.

## Install

Requires [Bun](https://bun.sh) - that's the entire point.

```sh
bun add bunmaska   # or: npm i bunmaska
```

Then scaffold, run, and package with the CLI:

```sh
bunx bunmaska init my-app   # a runnable starter: main + preload + renderer + config
cd my-app && bun install
bun run dev                 # run with file-watch + live reload
bun run build               # a standalone .app / .deb / .exe your users double-click
```

In a project the CLI lives in `node_modules`, so run it as `bunx bunmaska <command>` or from a package script; `bun add -g bunmaska` puts it on your `PATH`.

The CLI is *your* dev tool - it never ships inside your app. macOS and Linux run on the system WebKit with nothing to install; Windows (x64) is in beta on a from-source WinCairo build (never WebView2 - that's Chromium). The honest, per-platform status lives on the [platform support page](https://bunmaska.org/docs/platforms).

## CLI

| Command | What it does |
|---|---|
| `bunmaska init [name] [dir]` | Scaffold a runnable starter project (`init my-app`, `init .`, `init my-app .`). |
| `bunmaska dev` | Run the app with file-watch restarts + renderer live-reload. |
| `bunmaska run <entry> [args...]` | Run an entry file once, no watching; trailing args are forwarded. |
| `bunmaska build` | Package a distributable for the current OS (`--target` cross-builds). |
| `bunmaska keygen` | Generate the Ed25519 key pair that signs the auto-update feed. |
| `bunmaska engine <cmd>` | Manage the pinned-WebKit engine store (`list` / `which` / `install`). |
| `bunmaska doctor` | Report the runtime, store, and the WebKit your project resolves to. |

Full reference, every flag → **[bunmaska.org/docs/cli](https://bunmaska.org/docs/cli)**.

## What you get

An Electron-shaped API surface - `app`, `BrowserWindow`, `webContents`, `ipcMain`/`ipcRenderer` with a context bridge, `Menu`, `dialog`, `clipboard`, `Tray`, `Notification`, `nativeImage`, `safeStorage`, and more - plus an auto-updater and the engine store, all pure `bun:ffi`.

The README won't try to be the API reference, because that list only grows. The **full module list, per-platform status, and the exact Electron parity matrix** live where they can stay honest:

**→ [bunmaska.org/docs](https://bunmaska.org/docs/introduction) · [API parity matrix](https://bunmaska.org/docs/migrating/parity)**

## The part worth paying attention to

Two things that aren't "Electron but smaller" - they're structurally different.

**A native module is a `.ts` file.** Need a serial port, a USB device, the system keychain, IOKit? In Electron that's `node-gyp`, N-API, `electron-rebuild`, and a per-arch prebuild matrix that detonates every time you bump Electron. In Bunmaska you write a small TypeScript file that `dlopen`s the OS and calls it directly. No compiler. No build step. No ABI compatibility matrix. No Python summoning ritual when you upgrade. Nothing to rebuild, because there was never anything to build. → [Native modules](https://bunmaska.org/docs/native-modules/overview)

**Pin the exact WebKit you tested.** By default your app renders on the system's WebKit - that's what keeps it tiny. When byte-for-byte rendering consistency matters, pin a specific, signature-verified build from a shared engine store - installed once, used by every app that pins it. Tested equals shipped, without Electron's per-app browser. → [The engine store](https://bunmaska.org/docs/concepts/engine)

## FAQ

**Is this production-ready?** No. It's pre-1.0 for a reason. If you're already running this in production, we admire your courage and decline all responsibility. If you're a large company doing an evaluation, please read the version number three more times before proceeding.

**Why not just Electron?** No bundled Chromium - so your apps are small, and the OS patches the browser engine for you while you sleep. Plus native modules with no build step. If you need the last slice of the API or battle-tested stability *today*, use Electron and check back.

**Does it really have no Chromium?** Your app ships none. Everything renders on WebKit - the system framework on macOS and Linux, a from-source WinCairo build on Windows, never WebView2. The one Chromium in the project is opt-in: an experimental [Blink engine](https://bunmaska.org/docs/concepts/engine) on macOS, for development, which lives in the engine store and never ships inside an app.

**What breaks?** It's pre-1.0, so: some of the Electron surface isn't implemented yet (it throws a clear error naming the missing module, not a mystery failure at 2 a.m.), and a few APIs differ per platform. We publish exactly which on the [parity matrix](https://bunmaska.org/docs/migrating/parity) - no fantasy, no vapor.

**Is it single-process?** Partly. Your main process and the native UI share one cooperatively-pumped Bun process, and WebKit runs your pages in its own web process, so a crashing page doesn't take the app down. There's no Chromium-style process model to tune, and we're upfront about what that costs on the [trade-offs page](https://bunmaska.org/docs/compare/bunmaska-vs-electron).

## Contributing

You somehow found this repo before we told anyone. Hello. Open an issue, keep your expectations realistic, and try not to be a jerk. A proper contributing guide will exist once the project is less "held together with optimism."

```sh
git clone https://github.com/ipfizz/bunmaska.git
cd bunmaska && bun install
bun run validate        # format + lint + type-check + test
```

The docs site lives in [`website/`](./website); the framework is this repo's root and publishes to npm as `bunmaska`.

## Status

**Alpha** - `0.1.0-alpha.9`. It genuinely works on macOS, Linux, and Windows (x64), it's on npm, and everything deeper lives at **[bunmaska.org](https://bunmaska.org)**. If it's still 2027 and this file still opens with "alpha," feel free to open an issue titled *"are you OK."*

## License

[MIT](./LICENSE). Go wild.
