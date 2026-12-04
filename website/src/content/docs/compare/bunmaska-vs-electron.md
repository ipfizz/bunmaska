---
title: Bunmaska vs Electron
description: "bunmaska vs Electron: a fraction of the size, no bundled Chromium, buildless native modules, a drop-in API - and the rows where Electron still wins."
seoTitle: "bunmaska vs Electron - the honest head-to-head"
order: 1
---

The short version: on maturity, ecosystem, and depth-of-Windows, Electron wins - it's a decade-old incumbent running half your desktop. On size, supply-chain footprint, and native-module DX, Bunmaska wins by a structural margin Electron can't close without un-bundling Chromium. Bunmaska now runs on all three desktop OSes (Windows is x64-first, with a few engine-blocked APIs), so "no Windows" is no longer the simple dividing line it used to be.

## The table

| | Electron | Bunmaska |
| --- | --- | --- |
| Download size | 115 MB zip, 125 MB dmg | **38 MB zip, 43 MB dmg** |
| Installed size | 253 MB | **85 MB** |
| Memory, idle with one window | 82 MB | 78 MB |
| Startup to the first page (warm) | **0.27 s** | 0.42 s |
| Rendering engine | bundled Chromium (every app, again) | **system WebKit** by default, pinnable via the engine store (from-source WinCairo on Windows) |
| Runtime | Node + V8 | **Bun + JavaScriptCore** |
| Process model | multi-process (sandboxed renderers) | **one cooperatively-pumped main process**, pages in WebKit's web process |
| Native modules | node-gyp / N-API / electron-rebuild | **a `.ts` file that `dlopen`s the OS** |
| Compile step | yes | **none** |
| Runtime deps | several | **zero** |
| Platforms | Win / macOS / Linux | **Win (x64) / macOS / Linux** |
| API | the original | **drop-in, ~70-80% parity** |
| Maturity | 10+ years, runs everything | **beta** |

## Where Electron still wins (yes, really)

- **Windows depth.** Bunmaska now runs on Windows (x64), but Electron is still ahead there: Windows-on-ARM64, no engine-blocked APIs (Bunmaska can't serve custom `protocol://` or do `printToPDF`/`capturePage` on WinCairo), and a runtime you don't have to build/bundle yourself. If you need Windows ARM64 or those specific APIs today, Electron wins.
- **The process model.** Electron runs each renderer in a sandbox it controls and tells you when one crashes. Bunmaska's pages run in WebKit's own web process, so a crashing page leaves the app running (macOS reports it with `render-process-gone`; Linux and Windows don't yet), but your main process and native UI share one process, and the page's sandbox is whatever the OS's WebKit provides. That's a real defense-in-depth trade, not a rounding error.
- **Ecosystem & maturity.** electron-builder, Forge, a decade of Stack Overflow answers, thousands of compatible native modules, and actual production track record. Bunmaska has none of that yet.
- **The long tail of the API.** That last ~20-30% - `BrowserView`, sync IPC, the Chromium-internal surface - is where you'll hit walls.

## Where Bunmaska wins

- **Size & updates.** About 3× smaller to install and to download, updates a third the size, and no Chromium-CVE re-ship treadmill.
- **Buildless native modules.** The `node-gyp` / `electron-rebuild` treadmill simply doesn't exist. See [Native Modules](/docs/native-modules/overview).
- **Supply chain.** Zero runtime deps, no prebuilt native binaries, no postinstall scripts. Your SBOM is "Bun + your code."

## So which should you use?

If you need Windows ARM64, the full API surface, or battle-tested stability **today** - use Electron, and check back on Bunmaska later. If you're shipping a focused app for macOS, Linux, or Windows x64 and you care that it's small and doesn't drag a browser engine and a compiler toolchain along for the ride - that's exactly what Bunmaska is for.

## How we measured

Measured on 2026-12-03 on an Apple M5 MacBook (16 GB, macOS 26.4) with the same app on both sides: Electron's own [minimal-repro](https://github.com/electron/minimal-repro), one 800x600 window with a preload. Bunmaska ran the beta on Bun 1.4.5 and the system WebKit, built with `bunmaska build --dmg`. Electron 45.6.1 came from npm, packaged the way Electron Forge does it: `Electron.app` with the app in `Resources/app`.

- **Size:** `du` of the `.app`; the zip from `ditto -c -k`, the disk image from `hdiutil create -format UDZO`. Nearly all of Bunmaska's 85 MB is the Bun runtime.
- **Memory:** the summed `footprint` (the figure Activity Monitor shows) of every process the app runs, after 10 seconds idle: Bunmaska's app plus the three WebKit services it starts, Electron's main process plus its three helpers.
- **Startup:** from the shell launching the binary to the window's first `did-finish-load`, the median of five warm launches. A first launch after copying the app took 0.57 s for Bunmaska and 1.9 s for Electron.

These are macOS arm64 numbers for a tiny app. A Linux build also uses the system's WebKit (WebKitGTK), so it too carries only the Bun runtime; a Windows build embeds its WebKit engine, so it is larger. We have not measured those two yet.
