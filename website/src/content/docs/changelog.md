---
title: Changelog
description: Every published release gets an entry here - what shipped, what broke, and what we deferred, honestly.
order: 2
---

The current version is **`0.1.0-alpha.9`** (`npm i bunmaska` installs the latest published release). Newest first; still a curated snapshot rather than a per-commit log.

## Unreleased: `0.2.0-beta.1`

The beta: real Electron apps run after a dependency swap. A second review read every module against Electron's contract and fixed what it found, one work package at a time. There is no alpha.10. The [migration guide](/docs/migrating-from-electron) lists the apps we ran.

**Runs Electron apps**

- Alias `electron` to Bunmaska (`"electron": "npm:bunmaska"`): the package has Electron's default export, every Electron module name imports, `electron/package.json` resolves, and `bunmaska .` runs `package.json`'s `main`.
- Electron preloads run unchanged: `require('electron')` or `import ... from 'electron'`, Electron's sandboxed `process` and its `loaded` event.
- `bunmaska build` pre-bundles every preload it finds, so packaged preloads need no edits.
- IPC copies Electron's structured-clone values (`Date`, `Map`, `Set`, `bigint`, typed arrays, `Error`), in `webContents.send` too, and rejects a failed `invoke` with Electron's message.
- `ipcMain` is an `EventEmitter`, `ipcRenderer` has Electron's listener methods, and IPC events carry `senderFrame`, `processId` and `frameId`.
- `contextBridge` works as Electron's: synchronous calls, callbacks and promises in both directions, nested objects.
- Packaged apps resolve `loadFile` and preload paths against `app.getAppPath()`, map `__dirname` onto the shipped files, and set Electron's `process.resourcesPath`, `process.type`, `process.versions.electron` and `argv`.
- `loadFile` pages may load other `file://` URLs, so a Vite build's module scripts run.
- `loadURL` and `loadFile` return Electron's promise.
- `executeJavaScript` and `insertCSS` run past a page's strict Content-Security-Policy.
- `will-navigate` with `preventDefault`, `did-start-navigation`, `page-title-updated` (the window follows the page title), `destroyed`, and `did-fail-load` with the failed URL and Chromium's error codes.
- `window.open` and `target="_blank"` open real popups that keep `window.opener`, with `setWindowOpenHandler` and `did-create-window`.
- A page's `window.close()` closes its window.
- `render-process-gone` when a page's web process dies on macOS.
- The `webContents` module: `getAllWebContents`, `getFocusedWebContents` and `fromId`.
- Session frame preloads: `registerPreloadScript`, `setPreloads` and their getters.
- Main's `process.getSystemVersion()`, `getSystemMemoryInfo()`, `getProcessMemoryInfo()`, `getCPUUsage()`, `getHeapStatistics()` and `getCreationTime()`.
- Electron's startup calls are accepted, with one warning each (`app.commandLine`, `disableHardwareAcceleration`, `setLoginItemSettings` and more), and hooks that cannot work (`session.webRequest`, named partitions) throw `ERR_NOT_SUPPORTED`.
- Electron's TypeScript names (`BrowserWindowConstructorOptions`, `MenuItemConstructorOptions`, ...) are exported, so typed Electron code compiles.

**More of the API**

- `dialog`: the blocking `*Sync` forms, Electron's options, macOS sheets on the window you pass and the macOS checkbox, and `defaultId` / `cancelId` on every OS.
- `Menu`: Electron's standard roles and the `appMenu`, `fileMenu`, `editMenu`, `viewMenu` and `windowMenu` macros.
- A hidden macOS menu item keeps its accelerator.
- Per-window menu bars on Linux and Windows: `removeMenu`, `setMenu(null)`, `setMenuBarVisibility` and `autoHideMenuBar`.
- `protocol.handle` takes Electron's `Response` and `Promise` handlers.
- `clipboard.write()` and `clipboard.has()`.
- `Tray.getBounds()`, and `click` passes the bounds and the pointer position.
- `app.dock.hide()`, `show()` and `isVisible()`, and `app.setAppUserModelId` on Windows.
- `BrowserWindow` placement options: `x`, `y`, `center`, `minWidth`, `minHeight`, `alwaysOnTop` and `opacity`.
- `powerMonitor` idle time and state, battery state and the `on-ac` / `on-battery` events.
- `screen`'s `display-added`, `display-removed` and `display-metrics-changed` events.
- The notification `click` event on every OS.
- `systemPreferences` on macOS: media access, accessibility trust, user defaults and the accent color.
- `session.setPermissionRequestHandler` decides camera and microphone requests on macOS.
- Frameless windows drag from `--app-region` on every OS, and resize from their edges on Linux and Windows.
- The HTML fullscreen API on macOS.
- `autoUpdater` downloads an available update on its own and passes Electron's event arguments.
- `setLogSink` routes Bunmaska's own warnings into your logger.

**Platforms**

- An experimental Blink (CEF) engine on macOS, opt-in through a `cef-*` engine pin, under `bunmaska dev` and `run` only. See [the engine store](/docs/concepts/engine#the-blink-engine-experimental).
- Windows: per-monitor DPI in Electron's units, dark-mode and work-area change events, web storage kept under `userData`, Electron's dialog options and a `failed` notification event.
- Linux: `printToPDF`, `clearStorageData` and tray context menus, with the tray, power and keyring features on by default.
- Linux message boxes close when their `signal` aborts.
- Media and volume keys in `globalShortcut` on Windows and Linux.

**Tooling**

- `mac.protocols`, `mac.extendInfo` and `mac.entitlements` in `bunmaska.config.ts`.
- `bunmaska dev` follows the import graph: an edit restarts or rebuilds what imports it, wherever it lives.

**Changed**

- Bun 1.4.5 or newer: Bunmaska now tracks the latest stable Bun, and both the CLI and your app refuse an older one (`ERR_BUN_VERSION`).
- `safeStorage` keeps one key per `app.getName()`; blobs an alpha build sealed with its shared key still decrypt.
- A preload that throws or cannot load is logged, and its window opens without it, as in Electron.
- An unhandled promise rejection is logged instead of ending the app, as in Electron.
- macOS builds ship your files in `Contents/Resources` and libraries in `Contents/Frameworks`, are always code-signed (ad hoc without `--sign`), and get only the JIT entitlement unless `mac.entitlements` adds more.
- A built app ignores `.env`, `bunfig.toml` and the `BUNMASKA_*` engine variables.
- An update feed must match the app's name and channel, as the build recorded them.
- The public API is frozen in a snapshot that CI checks.

**Bug fixes** across every module and all three OSes.

## `0.1.0-alpha.9`

The pre-beta review: every module read line by line against Electron's contract, and a few hundred commits fixing what that turned up. We found more than we would like to admit, which is rather the point of looking. The engine catalogue and the React starter move to alpha.10. The parts you might notice:

**Behaviour changes**

- `app.quit()` runs Electron's whole sequence: `before-quit`, then every window closes (any `close` veto cancels the quit), then `will-quit` and `quit`. On macOS, Cmd+Q, the Dock's Quit and logout go through it too, and the `quit` menu role now works on Linux and Windows. The `quit` listener receives `(event, exitCode)`, as in Electron.
- A closed `BrowserWindow` or its `webContents` throws `TypeError: Object has been destroyed` instead of poking freed native objects; `isDestroyed()` tells you first.
- `protocol.handle` refuses built-in schemes (`https`, `file`, ...) and malformed names up front, instead of aborting at window creation on macOS. `protocol.handlerFor` and `protocol.clearForTesting` are gone.
- IPC arguments JSON would mangle (`Map`, `Set`, typed arrays) throw in the preload instead of arriving as `{}`, and an `invoke` whose reply cannot be serialized rejects instead of hanging. `contextBridge` calls no longer time out after 30 seconds (Electron has no timeout either), and the preload and bridge run in the top frame only.
- Auto-updates sign `update.json` as well as the artifact, so a feed is four files. `quitAndInstall` throws for an app that is not an installed bundle instead of quietly quitting, and the helper relaunches the old app if the swap fails.
- `bunmaska build` ships only allowlisted file types beside the executable (a signing key next to your entry now stays home), requires macOS 13, and refuses `--notarize` without a Developer ID `--sign`. A config `icon` a target cannot use is skipped with a warning instead of failing the build.
- An uncaught main-process exception shows Electron's error box and the app keeps running, instead of the process exiting. Your own `uncaughtException` listener still wins.
- `session.clearStorageData` rejects `origin` / `storages` filters rather than quietly clearing everything.

**New**

- `BrowserWindow.fromWebContents`, `BrowserWindow.getFocusedWindow`, `event.reply` for `ipcMain.on`, Electron's `click(menuItem, window, event)` with checkbox and radio toggling, and the optional leading window argument on `dialog` methods.
- Electron's default application menu on macOS for apps that set none, so Cmd+Q and copy/paste work out of the box. Built apps ship a `package.json` beside the executable, so `app.getName()`, `app.getVersion()` and `autoUpdater` see your app instead of `bunmaska-app` at `0.0.0`.
- Numpad and `Insert` global shortcuts on every platform.
- Real display origins, work areas and cursor position on macOS; the `move` event and an enforced `setMinimumSize` on Windows; `httpOnly` cookies that persist on macOS; JPEG quality on Linux; `engine.embed: true` for Windows builds.

**Fixes** (a small selection)

- Closed macOS windows, menus and WebKit configurations are released, and so are Linux dialogs, tray icons and notifications. A collected `NativeImage` frees its native image on every platform.
- Linux apps install under `usr/lib/<slug>` with a single `usr/bin` link, the `.deb` pins the GTK 4.10 and WebKitGTK 2.42 floors, and notifications, tray items and sleep inhibitors carry your app's name instead of ours.
- Several crash classes: callbacks throwing through native frames, an X error on a shortcut another app holds, by-value struct arguments on x86_64.
- The dev loop rebuilds the renderer before every restart, restarts for `.js` main modules, tells you to restart after a config edit, and force-kills an app that ignores `SIGTERM`.

**Docs**

- Every API page was re-checked against the code, and the [parity page](/docs/migrating/parity) gained a list of deliberate deviations from Electron, plus the gaps this review left open.

## `0.1.0-alpha.8`

A documentation-versus-reality pass, three real bugs it flushed out, and Bun 1.4. Every claim in the docs was checked against the code; where they disagreed, one of them was fixed. The React starter and the engine catalogue move to alpha.9.

**Fixes**

- A `will-quit` (or `before-quit`) veto keeps the app alive for real: the native run loop used to be stopped on `will-quit` before the veto was honoured, so an app that cancelled its own quit stopped receiving native callbacks. The run loop now stops on `quit`, which only fires once no listener vetoed.
- `bunmaska init my-app .` works - `init` takes `[name] [dir]`, so a named project can scaffold into the current directory.
- A dev restart no longer steals focus from your editor: the respawned app comes up behind whatever is frontmost (macOS, Linux, Windows).
- `bunmaska build` honours `name`, `id` and `icon` from `bunmaska.config.ts` (flag > config > entry file name). It used to read only the flags.
- Linux builds target the host architecture: `<Name>-linux-arm64.tar.gz` and an `arm64` `.deb` on arm64 hosts, and the `.deb` carries the app's own `package.json` version instead of the framework's.
- `engine.embed` on a Linux build is refused with a clear error (it used to silently drop the WebKitGTK dependency without shipping an engine), and `--embed-engine` is rejected for non-Windows targets.
- `bunmaska <command> --help` prints the usage instead of "unknown flag".
- `doctor` and `engine which` say "run bun install" when the config cannot be imported, instead of dumping the resolver stack.
- `BrowserWindow` emits `maximize` / `unmaximize` on macOS (derived from `isZoomed` across resizes; AppKit has no zoom notification).
- `Menu.setApplicationMenu(null)` on Linux tears down the bars of windows that already have one.
- `Notification` `silent: true` is honoured on Linux via the freedesktop `suppress-sound` hint.
- A `NativeImage` marked as a template renders as a template in the macOS menu bar `Tray`.
- `MenuPopupOptions`, `WebPreferences`, `LoadFileOptions`, `MouseInputEvent`, `KeyboardInputEvent`, `NativeInputEvent` and `DEFAULT_MIME_TYPE` are exported from `bunmaska` as the docs claimed.

- The renderer build defines `NODE_ENV` per command: `dev` builds the React development runtime, `build` the production one. Bun 1.4 picks the JSX runtime from that define, so packaged apps stop shipping development React.
- Bunmaska is developed and tested on Bun 1.4.2 (CI on all three platforms); Bun 1.3 still works.

**Docs**

- The API reference, CLI, building, shipping, engine and parity pages now match the code, per platform; a new [errors](/docs/api/errors) page documents the `BunmaskaError` family.

**Housekeeping**

- One spawn helper for the build tools, one accelerator parser, one backend selector for the platform-split modules.

## `0.1.0-alpha.7`

The dev loop, rebuilt - and updates you can actually ship. Plus the API cells the parity page had been admitting to: `session.cookies`, Linux `capturePage`, and real macOS window geometry.

**Highlights**

- **Bunmaska owns the renderer build.** A `renderer` block in `bunmaska.config.ts` (`entry` / `outDir` / `copy`) makes `bunmaska dev` rebuild and **live-reload** on a renderer change instead of restarting the app, and `bunmaska build` ships the output as `renderer/` beside the executable on all three platforms. The output is deliberately one recipe - a classic IIFE bundle (`file://` blocks ES modules) with `NODE_ENV=development` defined (Bun emits `jsxDEV` regardless of tsconfig; the production React runtime stubs it out). See [Building & Distribution](/docs/building#bundling-your-renderer).
- **A dev loop that doesn't waste saves.** Changes are content-hashed, so a no-op save or metadata touch no longer restarts anything; atomic editor saves are never lost (directory rescan with a seeded content baseline); restarts await the old process's exit (no double windows, no lost single-instance lock); preload edits restart instead of re-injecting the stale script; `dist/` is watched so your own bundler's output live-reloads; a reload after the app quit says "app is not running" instead of pretending. `dev` and `run` now respect the [engine pin](/docs/concepts/engine) too.
- **Window position survives dev restarts.** The first window's bounds persist to `.bunmaska-dev-state.json` (the scaffold's `.gitignore` covers it) and are restored on the next start. Strictly dev-only - a packaged app never touches it.
- **Updates you can actually ship.** `bunmaska keygen` mints an Ed25519 key pair; `build --update --update-key` writes a detached `.sig` beside the artifact (skipping the key warns loudly - the runtime **refuses unsigned updates**); `setFeedURL` takes `{ url, publicKey, channel }`, requires https, and rejects cross-channel or cross-platform manifests; and `quitAndInstall` performs a **real swap** - a detached helper waits for exit, extracts to a temp sibling, rename-swaps, and relaunches. Zip-bomb size caps guard the decompression. `AutoUpdaterImpl` is exported (the docs said so; now it's true), and the installer stays injectable. [The full flow](/docs/building#auto-updates).
- **`session.cookies` on macOS and Linux.** `get`/`set`/`remove` with Electron's filter semantics. Windows rejects honestly (the WinCairo C API has no cookie read/write entry points), and macOS cannot persist `httpOnly` (no public NSHTTPCookie key). See [session](/docs/api/session).
- **`capturePage` on Linux** via `webkit_web_view_get_snapshot` - the visible viewport as a PNG-backed `NativeImage`.
- **Real macOS window geometry.** `getBounds` now reads the actual on-screen frame from the window server, in global top-left coordinates (Electron's contract - beating the `bun:ffi` no-struct-return wall via `CGWindowListCopyWindowInfo`); `setBounds`/`setPosition`/`setSize` set the frame in the same space, and a `move` event fires on drags.
- **`--notarize` is real.** With `APPLE_ID`, `TEAM_ID`, and `BUNMASKA_NOTARIZE_PASSWORD` set it zips the signed `.app`, submits via `xcrun notarytool --wait`, and staples the ticket; missing credentials skip with guidance instead of failing the build.

**Fixes**

- `import { app } from 'bunmaska/electron'` works - the shim now has named exports, as the migration guide always claimed.
- `webContents.send` before the first load finishes is queued and delivered on `did-finish-load` on macOS, matching Linux.
- `Menu.setApplicationMenu(null)` actually clears the native menu bar (it used to only null the stored reference).
- `Super`/`Meta` in accelerators maps to Cmd on macOS (it used to register the bare key).
- X11 global shortcuts match their exact modifiers and survive NumLock/CapsLock (all four lock-bit grab variants are registered).
- Windows `getClientSize` reads the RECT via the pointer, not the stale JS view of the buffer.
- Registering a duplicate ObjC runtime class name throws instead of silently corrupting (nil `objc_allocateClassPair` + `class_addMethod`).

**Housekeeping**

- `tools/` and `scripts/` are under the same lint + type-check gates as `src/`.
- A comment-accuracy and test-suite pass: stale claims corrected, change-detector tests pruned, and the per-OS test budgets ratcheted to each CI leg's measured numbers.

## `0.1.0-alpha.6`

Foundation: the distribution pipeline, trusted input, and the crash-class + security fixes that have to land before the testing framework does. This is not that testing framework - no coverage gates, skip budgets, or shared harness shipped here.

**Highlights**

- **The signed engine feed is LIVE.** `bunmaska engine install <id>` takes a bare engine-id, resolves it to the official feed at `engines.bunmaska.org` (or a configured `engine.feed.url` mirror), verifies the Ed25519 signature against the baked release key and the content hash, and installs it. The first WinCairo engine (`webkit-2-2.53.3-bunmaska1-windows-x64`) is hosted, and the full loop is proven end to end - download, verify, install, render. `bunmaska engine available` lists what the feed publishes (read from a live `index.json`), and the new [Engine Repository](/docs/concepts/engine-repository) page covers which engines exist per platform and how to install one. A local engine directory still installs before any feed routing, and an already-installed id is a no-op. See [Pinned WebKit Engine](/docs/concepts/engine).
- **`webContents.sendInputEvent(event)` - trusted input on Windows.** Synthesize a real mouse or keyboard event that the page sees as `isTrusted === true`, which a script-dispatched event can never fake. **Windows only** (WinCairo, via Win32 messages); macOS and Linux throw `UnsupportedPlatformError`. It validates at the boundary - a `TypeError` on an unknown `type`, on non-finite mouse `x`/`y` (a typo can't fire a trusted click at 0,0), or on an empty `keyCode` - instead of a silent no-op. Coordinates are client pixels from the view's top-left, correct at 100% display scale. Honest limits, all follow-ups: no keyboard modifiers yet, synthesized drags don't carry button state, and `KeyboardEvent.code` / scan codes / F1-F24 aren't wired. See [webContents](/docs/api/web-contents).
- **`loadFile` gets Electron's options.** `webContents.loadFile(filePath, options?)` and `BrowserWindow.loadFile(...)` now accept `{ hash, query, search }`. The file path is percent-encoded, so names with spaces / `#` / `?` load correctly - which means a route fragment goes in `options.hash`, not inside the path. Hash-routed SPAs finally have a supported path. See [webContents](/docs/api/web-contents).
- **One shared WebKit context on Windows.** All windows and views share a single WebKit context, so a login in one window is a login in the next (session / SSO parity), instead of each view starting from an empty jar.
- **Smaller Windows binaries.** The Windows build minifies whitespace and syntax. It deliberately does **not** mangle identifiers - that would break `Function.name` and stack traces - so error messages stay readable.
- **Event-driven macOS run loop.** The cooperative pump no longer polls AppKit at a fixed 60 Hz. It sleeps in `CFRunLoopRunInMode` until a native event arrives - input wakes it instantly - and backs off adaptively when idle. On an idle window that is roughly **10x less CPU** (~2.5% > ~0.2%) with no added input latency. One honest trade-off: while the UI is idle, *main-process* JS timers run at up to ~125 ms granularity (renderer `requestAnimationFrame` and IPC are unaffected - they ride the native event path). A true libuv-style integration like Electron's isn't possible from pure `bun:ffi` today - Bun's loop is uSockets, not libuv, and its tick/wakeup primitives aren't exported ([oven-sh/bun#18546](https://github.com/oven-sh/bun/issues/18546)) - so this is the best event-driven behavior achievable while staying single-threaded.

**Fixes**

- **Linux multi-window crash.** Closing a window from its title bar ran `disconnectAll()`, which freed a GTK signal callback that GTK was mid-return into - a SIGSEGV in any multi-window app. Disconnect is now synchronous and the callback close is deferred a tick.
- **macOS window use-after-free (and the leak that fix could have caused).** `setReleasedWhenClosed:NO` stops AppKit from deallocating the window out from under us on close; a deferred, guarded release of the `NSWindow` + `WKWebView` in `willClose` keeps that from turning into a leak.
- **`loadFile` percent-encoding.** A raw `file://${path}` produced a nil `NSURL` and silently loaded nothing for any path with a space, `#`, or `?`; paths are now percent-encoded via `pathToFileURL`.
- **Two Windows engine-install bugs.** A UTF-8 BOM on `engine.json` broke `JSON.parse`, and the tar extractor mangled a backslash `-C` path - both fixed, and the previously-skipped Windows remote-install test is unskipped.
- **`dom-ready` fired twice.** It emitted twice per navigation on Windows; now once.
- **Windows synthesized keystrokes.** `char` on a named key (Enter, etc.) used to type its first letter ("E"); it now emits the control code or nothing. Keystrokes are also sent past the message queue so the pump's `TranslateMessage` no longer synthesizes a duplicate `WM_CHAR`.

**Security**

- **Engine downgrade / substitution closed.** The signature covers the artifact bytes, not the id binding - so a stale or compromised mirror could serve a genuinely release-signed *older* engine under a *newer* pinned id, and it verified and ran. The store now binds the install directory to the id inside the signed `engine.json` and rejects a mismatch.
- **Reserved store ids rejected.** A hostile manifest id like `.links` or `__dirlock` could have clobbered the store's internals; `assertSafeEngineId` now refuses reserved and dotfile ids.
- **The store lock now guards install-vs-gc.** The previously-dead `withLock` now wraps the swap-into-place on install and all of `gc`, so a concurrent install can't race a prune. The slow extract stays outside the lock.

## `0.1.0-alpha.5`

Frameless windows, a real preload, and a dev loop that doesn't blink.

**Highlights**

- **Custom frameless title bars.** `frame: false` windows get an app-region drag handle and built-in window controls, shared across platforms - native drag on macOS, real controls on Windows. See [Frameless Windows](/docs/concepts/frameless-windows).
- **Preloads can import.** The preload is now bundled before injection, so `import`s in your preload work instead of silently breaking `window.api`.
- **`BrowserWindow.setPosition` / `setBounds`** - full on Windows, best-effort on macOS and Linux.
- **Live reload in dev.** `bunmaska dev` reloads the renderer when assets change instead of restarting the whole app.

**Fixes**

- `bunmaska build` skips dotfiles and never copies the build output into itself when collecting runtime assets.
- Windows web view is sized to the client area, so content is no longer clipped by the window frame.
- The frameless title-bar script no longer leaks `__bunmaska` into the page world on macOS and Linux.

## `0.1.0-alpha.4`

macOS packaged apps now actually work. Building a real app surfaced four bugs that each broke a double-clickable `.app`; all four are fixed, so `bunmaska build` produces a window that opens and responds to clicks and keys.

**Fixes**

- **Windows now appear.** A bundled app is brought to the foreground when its first window is shown, not only once at startup before any window exists.
- **Apps respond to input.** The macOS run loop now dispatches AppKit mouse and keyboard events (`nextEventMatchingMask:` / `sendEvent:`) each tick - the window used to render but ignore clicks.
- **Built apps no longer crash on launch.** `bunmaska build` copies your runtime assets (the page, the preload, CSS, images) beside the executable, and the scaffold resolves them by the executable's path when compiled - a compiled binary can't read files from `import.meta.dir`.
- **Signed apps no longer trap.** Code-signing grants the JIT entitlements Bun needs (`allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`); without them a hardened-runtime app died on its first FFI call.

**Known limit**

- The macOS run loop is a cooperative ~60 Hz poll - complete and correct, but not yet event-driven (so up to ~16 ms input latency). An event-driven `CFRunLoop` integration is the next focused change.

## `0.1.0-alpha.3`

The first npm release - and Bunmaska became cross-platform on three OSes with a full **Windows** backend landed on `main`.

**Highlights**

- **Published to npm** - `npm i bunmaska`.

- **Win32 + WinCairo WebKit runtime** in pure `bun:ffi` - native windows + a cooperative message pump, the WinCairo WebKit view, renderer↔main IPC with context isolation, an **application menu bar**, and the secondary modules: clipboard (text/HTML/**images**), dialogs, menus, tray, notifications, `safeStorage` (DPAPI), screen, shell, global shortcuts, power monitor/blocker, native theme, and `session.clearStorageData`. Green on a `windows-latest` CI runner next to macOS and Linux.
- **From-source WinCairo engine** - we compile WebKit's WinCairo port from source (a clang-cl build), relocate it into the engine store, and proved a real `BrowserWindow` loads + runs JS from the store with no system WebKit (`STORE_ENGINE_OK`). A reproducible build script + CI workflow ship with it.
- **Honest per-platform parity matrix** published - every API cell marked full / partial / engine-blocked across macOS, Linux, and Windows.

**Caveats (documented, not hidden)**

- **Engine-blocked on WinCairo:** custom `protocol://` schemes, `printToPDF`, and `capturePage` - the WinCairo WebKit2 C API exposes no entry point for them.
- **x64 only** (upstream WinCairo is x64-only; ARM64 is on the roadmap). A **hosted prebuilt engine** is still pending - for now you build + embed the engine (proven) rather than fetch it.

## `0.1.0-alpha.2`

The pinned-WebKit engine store - the opt-in path to "tested == shipped." Most apps still use the system WebKit by default; this adds the machinery to ship the exact build you tested. See [Pinned WebKit Engine](/docs/concepts/engine).

**Highlights**

- **Side-by-side engine store** at `~/.bunmaska/webkit/` - id-addressed, many versions coexist, each app resolves its own pin (no global switch). Install marker, content-hash integrity, refcount, and garbage collection.
- **Launch resolver** - env > baked `engine.id` > marker check > loud fallback to the system WebKit if a pin is missing (the app still launches).
- **`bunmaska engine` CLI** (`list` / `which` / `install` / `use` / `prune` / `verify`) and **`bunmaska doctor`**.
- **Signed feed install** - `engine install <url>` verifies an Ed25519 signature + content hash before extracting.
- **Apps register on launch** so `prune` only collects engines nothing needs.
- On Linux, a pinned app loads its WebKit from the store rather than the system soname.
- Fixed: the generated `.deb` now declares its WebKitGTK + GTK `Depends`.

**Still in progress**

- A **self-contained, relocatable WebKit** that builds and loads from the store - its full dependency closure travels with it (`$ORIGIN`). Next: serving the prebuilt engines from a signed feed + the final render pass.
- macOS pinned engine (designed, feasible); engine delivery to end users (embed / auto-fetch). _(Windows via WinCairo has since landed - see alpha.3 above.)_

## `0.1.0-alpha.0`

The first public alpha. It genuinely works on **macOS and Linux** (x64 and ARM), with no bundled Chromium and zero compiled native code.

**Platforms**

- macOS - AppKit + `WKWebView` via `objc_msgSend`.
- Linux - GTK 4 + WebKitGTK 6 via `dlopen`.
- x64 and ARM64 (incl. Raspberry Pi where WebKitGTK 6 is available).

**Modules (21)**

`app` · `BrowserWindow` · `webContents` · `ipcMain` / `ipcRenderer` · `contextBridge` ·
`Menu` / `MenuItem` · `dialog` · `clipboard` (incl. images) · `Tray` · `Notification` ·
`nativeImage` · `nativeTheme` · `globalShortcut` · `shell` · `protocol` · `screen` ·
`powerMonitor` · `powerSaveBlocker` · `safeStorage` · `session` · `autoUpdater`.

See the full [API Reference](/docs/api/app) for what each one actually implements, and the [parity matrix](/docs/migrating/parity) for the honest gaps.

**Highlights**

- Real context isolation in a dedicated isolated world on both platforms.
- The CLI: `bunmaska init` / `dev` / `run` / `build`.
- Packaging to real distributables - `.app`/`.dmg` (macOS), AppDir/`.deb` (Linux) - plus a pure-Bun `autoUpdater` (check > download > verify > stage).
- `webContents.capturePage` + `printToPDF` and `session.clearStorageData` (macOS).

**Known limits**

- **Alpha** - the API surface will move between releases. Pin your version.
- **Windows is beta** (x64, from-source WinCairo - see the [roadmap](/roadmap)); ARM64 waits on upstream.
- ~70-80% Electron parity; `session.cookies` and some `webContents` events are still in progress.
- `autoUpdater.quitAndInstall`'s final atomic swap-and-relaunch is experimental.

> The [roadmap](/roadmap) is the forward-looking companion to this page: every stop between here and beta, with exit criteria.
