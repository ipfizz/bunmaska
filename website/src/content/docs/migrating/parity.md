---
title: API Parity & Gaps
description: "Which Electron APIs work in Bunmaska on macOS, Linux and Windows, what behaves differently, and what to do when something is missing."
seoTitle: "Electron API parity matrix - per module, per platform"
order: 2
---

We're allergic to lying in tables, so here's the honest map. Electron's main process has 41 modules; Bunmaska implements **23 of them**, which covers most of what a typical webview app uses. Of the other 18, four are [not built yet](#not-implemented-yet) and fourteen are [out of scope by design](#out-of-scope-by-design). It runs on **three platforms**, and none of them bundles Chromium (the opt-in [Blink engine](/docs/concepts/engine#the-blink-engine-experimental) on macOS is a separate, experimental install):

- **macOS** uses AppKit and the system's own WebKit (`WKWebView`).
- **Linux** uses GTK 4 and the system's WebKitGTK 6.
- **Windows** uses Win32 and **WinCairo**, a Windows build of WebKit. Windows has no system WebKit, so Bunmaska builds WinCairo from source, and your Windows app has to carry it. Embed it with `engine.embed: true` or `bunmaska build --embed-engine <dir>`. Without an engine, the app refuses to start. See [Building for Windows](/docs/building#windows).

Support is not the same on every platform, and we won't pretend it is. Start with the table for the one-line summary, then read the module's section below it for the details. Electron methods Bunmaska has not built at all are listed at the bottom of each API page, under "Not in Bunmaska (yet)" (for example, [app](/docs/api/app#not-in-bunmaska-yet)).

## How to read the table

- <span class="st st-full" role="img" aria-label="full"></span> **Full.** Everything Bunmaska offers in this module works on this OS. A few differences from Electron apply on every OS, such as async clipboard reads. The note and the module's section list them.
- <span class="st st-partial" role="img" aria-label="partial"></span> **Partial.** It works on this OS, with gaps you should plan around. The note and the module's section say exactly which.
- <span class="st st-blocked" role="img" aria-label="engine-blocked"></span> **Engine-blocked.** It can't be built on this OS today, because the WebKit build Bunmaska uses there lacks the piece it needs. `printToPDF` and `capturePage` reject with `UnsupportedPlatformError`. `protocol.handle` is the exception: it registers without an error but never serves anything (see [`protocol`](#protocol)). This changes only if WebKit adds the missing piece. See [why](#why-some-things-cant-work-on-an-os).
- <span class="st st-none" role="img" aria-label="not implemented"></span> **Not implemented.** Not built on this OS yet, though nothing in the platform stops it. Calling it throws `UnsupportedPlatformError`, or rejects with it when the method returns a Promise. To fall back, catch it: import `UnsupportedPlatformError` from `bunmaska/main`, or check `err.code === 'ERR_UNSUPPORTED_PLATFORM'`. [Still to do](#still-to-do) says what is planned.

## The matrix

| Module | macOS | Linux | Windows | Notes |
| --- | :---: | :---: | :---: | --- |
| `app` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Lifecycle, quit, paths and locale work everywhere. The about panel shows the name and version only (`setAboutPanelOptions` is inert); Windows shows it in a message box.](#app) |
| `BrowserWindow` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [On Linux your app can't position its windows or tell when the user minimizes one. Windows reports moves and resizes only when a drag ends.](#browserwindow) |
| `webContents` (core) | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Loading, navigation, scripts and IPC work everywhere. Windows has no DevTools yet, and its popups are untested.](#webcontents-core) |
| `webContents.printToPDF` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-blocked" role="img" aria-label="engine-blocked"></span> | [macOS and Linux. Engine-blocked on Windows.](#webcontentsprinttopdf) |
| `webContents.capturePage` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-blocked" role="img" aria-label="engine-blocked"></span> | [macOS and Linux. Not possible on Windows today.](#webcontentscapturepage) |
| `webContents.sendInputEvent` | <span class="st st-none" role="img" aria-label="not implemented"></span> | <span class="st st-none" role="img" aria-label="not implemented"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Windows only, without modifier keys.](#webcontentssendinputevent) |
| `ipcMain` / `ipcRenderer` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | [Works everywhere, with Electron's structured-clone values and invoke errors.](#ipcmain-and-ipcrenderer) |
| `contextBridge` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [On Windows the preload is not isolated from the page.](#contextbridge) |
| `Menu` / `MenuItem` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Menu keyboard shortcuts work on macOS only.](#menu-and-menuitem) |
| `dialog` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Linux ignores the parent window, and only macOS shows sheets. Windows can't show custom button labels.](#dialog) |
| `clipboard` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | [Text, HTML and images everywhere. Reads return Promises.](#clipboard) |
| `Tray` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Context menus work on all three. Linux needs a panel that speaks StatusNotifierItem.](#tray) |
| `Notification` | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | [macOS needs a packaged `.app`. `click` works on all three.](#notification) |
| `nativeImage` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Works everywhere. Windows ignores JPEG quality.](#nativeimage) |
| `nativeTheme` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Forcing light or dark with `themeSource` restyles the page on macOS only.](#nativetheme) |
| `globalShortcut` | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-full" role="img" aria-label="full"></span> | [Linux works under X11 only. Media keys work on Windows and Linux, not macOS.](#globalshortcut) |
| `shell` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-full" role="img" aria-label="full"></span> | [Works everywhere. Linux can't highlight the file in its folder.](#shell) |
| `protocol` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-blocked" role="img" aria-label="engine-blocked"></span> | [Custom schemes like `app://` serve on macOS and Linux. Not possible on Windows today.](#protocol) |
| `screen` | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Hot-plug events fire. Linux can't read the cursor or work area.](#screen) |
| `powerMonitor` | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Idle, battery, sleep and lock. Linux idle time is always 0; sleep/lock need logind.](#powermonitor) |
| `powerSaveBlocker` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-full" role="img" aria-label="full"></span> | [Blocks idle sleep. On Linux both types do the same thing.](#powersaveblocker) |
| `safeStorage` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-full" role="img" aria-label="full"></span> | [One key per `app.getName()`. Linux needs a running keyring.](#safestorage) |
| `systemPreferences` | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Media permissions, accessibility trust, user defaults and the accent color on macOS.](#systempreferences) |
| `session` | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [One default session. Cookies on macOS and Linux only.](#session) |
| `autoUpdater` | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Signed updates download, install and relaunch on all three. The feed is Bunmaska's own, and `.deb` installs can't update themselves.](#autoupdater) |
| `crashReporter` | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Accepted so startup code runs, but no crash report is ever collected.](#accepted-but-ignored-or-refused) |
| Accelerator strings, `app.getPath` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | [Parse and resolve the same on all three.](#accelerator-strings-and-appgetpath) |
| `requestSingleInstanceLock` | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-full" role="img" aria-label="full"></span> | <span class="st st-partial" role="img" aria-label="partial"></span> | [Not yet tested on Windows.](#requestsingleinstancelock) |

## Module by module

### `app`

Works like Electron on all three: `whenReady`, the quit sequence, `getPath`, name and version, and locale. The single-instance lock works too, though it is not yet tested on Windows (see [`requestSingleInstanceLock`](#requestsingleinstancelock)).

Quitting follows Electron's order. `app.quit()` fires `before-quit`, then closes every window, then fires `will-quit` and `quit`. Any window's `close` listener can cancel the quit, and so can `before-quit` and `will-quit`. Page `beforeunload` handlers don't run and can't cancel it. The `quit` menu role runs the same sequence on every OS. On macOS, Cmd+Q, the Dock's Quit and logging out run it too.

- **macOS:** everything above, plus `app.dock`, the badge count, `hide`/`show`, the about panel, and the `activate`, `open-url` and `open-file` events (`open-url` for the URL schemes a build declares in [`mac.protocols`](/docs/building#url-schemes-infoplist-keys-and-entitlements)).
- **Every OS:** URL schemes and launch at login are not registered at runtime. `setAsDefaultProtocolClient` and its two siblings return `false`, and `setLoginItemSettings` does nothing, each with one warning; `getLoginItemSettings` reports an app that is not a login item. On macOS, declare schemes in [`mac.protocols`](/docs/building#url-schemes-infoplist-keys-and-entitlements) instead. Main's `process` has Electron's `getSystemVersion`, `getSystemMemoryInfo`, `getProcessMemoryInfo`, `getCPUUsage`, `getHeapStatistics` and `getCreationTime`, in Electron's shapes and units. The numbers come from Bun's own counters, so a few fields Bun cannot see (shared memory, idle wakeups, the heap limit) are `0` or an estimate.
- **Linux:** `showAboutPanel()` opens a GTK about dialog with your app's name and version.
- **Windows:** Windows has no standard about panel, so `showAboutPanel()` shows a message box with your app's name and version, as Electron does.
- **Linux and Windows:**
  - `app.dock` is `undefined`, as in Electron.
  - `setBadgeCount` shows nothing and returns `false`, though `getBadgeCount` still returns what you set.
  - `hide`, `show` and `setActivationPolicy` do nothing, and `isHidden()` / `isActive()` return `false`.
  - `activate`, `open-url` and `open-file` never fire, because they come from macOS itself.

### `BrowserWindow`

Works like Electron on macOS. `getBounds`, `setBounds` and `setPosition` use the window's real on-screen frame, measured from the top-left corner of the primary display, as Electron does. The `move` event fires when the user drags the window.

On every OS, `BrowserWindow.fromWebContents` and `getFocusedWindow` work, and a closed window (or its `webContents`) throws `TypeError: Object has been destroyed` when you use it, as in Electron. Check `isDestroyed()` first if you are unsure.

- **Linux:** GTK 4 gives apps no way to place their own windows, and Wayland forbids it outright. The desktop decides where windows go. So on Linux:
  - `setPosition` and `center` do nothing.
  - `setBounds` applies the size and ignores `x` and `y`.
  - `getBounds` and `getPosition` always report `x` and `y` as `0`.
  - The `move` event never fires.
  - `setAlwaysOnTop` does nothing, because GTK 4 dropped that feature.
  - `setSize` sets the size of the content area, not the outer frame.
  - A frameless window moves by its `--app-region: drag` areas and, when resizable, resizes from its 5 px border, as in Electron, but the cursor does not change over that border.
  - `minimize` and `restore` fire for your own `minimize()` and `restore()` calls and, on X11 with GTK 4.12 or later, when the user minimizes or restores the window. Wayland never tells an app its window was minimized, so there `isMinimized()` follows your own calls, and a window the user brings back reports `restore` when it gets focus.
- **Windows:** geometry, the `move` event and `setMinimumSize` work. A frameless window moves by its `--app-region: drag` areas and, when resizable, resizes from its 5 px border with the system's snap, as in Electron, but the cursor does not change over that border. Two gaps:
  - While the user drags or resizes a window, `move` and `resize` arrive when they let go of the mouse, not continuously. The page itself follows the resize as it happens.
  - To your code, a closed window behaves as on the other OSes: `closed` fires, and using it throws `Object has been destroyed`. Behind the scenes, Bunmaska only hides the native window and loads a blank page into it, because tearing down a live WebKit view crashes on Windows today. That memory is freed only when the app exits, so an app that opens and closes many windows uses more memory over time.

On Linux and Windows every window shows a copy of the application menu bar. `removeMenu()`, `setMenu(null)`, `setMenuBarVisibility()` and `autoHideMenuBar` hide it per window, though Alt does not bring an auto-hidden bar back, and there are no per-window menus: `setMenu(menu)` shows the application menu. On macOS these do nothing, as in Electron.

Native parent, child and modal windows (`parent` / `modal` constructor options) are not implemented on any OS. A page's `window.open` popup is a `BrowserWindow` of its own that keeps `window.opener`; see [`webContents`](#webcontents-core). The [BrowserWindow page](/docs/api/browser-window#not-in-bunmaska-yet) lists the rest.

### `webContents` (core)

Loading pages, navigation events, `executeJavaScript`, zoom, `insertCSS` and `send` work on all three. `loadURL` and `loadFile` return Electron's promise, and `executeJavaScript` and `insertCSS` ignore the page's Content-Security-Policy as Electron's do. On Windows that goes through WinCairo's `WKPageCallAsyncJavaScript`, not yet verified on a real Windows machine; with an engine that lacks it, a script of several statements still needs `'unsafe-eval'` (one expression never does).

`will-navigate` fires for a main-frame navigation the page starts and `event.preventDefault()` keeps the page, on every OS, so Electron's [navigation lock](https://www.electronjs.org/docs/latest/tutorial/security#13-disable-or-limit-navigation) works. macOS and Blink ask before the request goes out; Linux and Windows as the load starts, stopping a refused page before it runs, and they also ask about history steps. `did-start-navigation`, `page-title-updated` and `destroyed` fire as in Electron, `did-fail-load` passes the URL that failed and Chromium's error codes, and `getURL()` is the committed URL, never one still loading. The page's `window.close()` closes its window (a `close` listener can veto it); on Windows that is unverified.

Pages run in WebKit's own web process on every OS, as Chromium's renderers do. When that process dies, macOS emits `render-process-gone` and leaves the page blank until you load it again, as Electron does; Linux and Windows don't report it yet.

`setWindowOpenHandler` is called for `window.open()` and for `target="_blank"` links and forms, and with no handler every popup opens, as in Electron. `{ action: 'allow' }` opens a real popup: the page gets its window object back, the popup keeps `window.opener` (OAuth popups work), `did-create-window` fires, and the popup closes with its opener unless you return `outlivesOpener: true`. `frameName` is always `''`, and only on macOS (WebKit and Blink) can the page's `features` size the popup. On Windows popups are unverified. To send the URL to the browser instead, check its scheme (`https:`, `mailto:`), call `shell.openExternal(url)` and return `{ action: 'deny' }`.

- **macOS and Linux:** as in Electron, a right-click shows no built-in menu (WebKit's Reload and Inspect Element are gone) and the inspector stays off until `openDevTools()`; `webPreferences.devTools: false` keeps it off.
- **macOS:** `openDevTools()` opens the Web Inspector through a private WebKit API. If that API is missing, it logs a warning instead of throwing. `alert()`, `confirm()` and file inputs open native sheets, or an app-modal dialog while the window is hidden or minimized, and closing the window answers an open one with cancel. `prompt()` returns `null`, as in Electron.
- **Linux:** `openDevTools()` opens the WebKitGTK inspector. A page's `window.print()` opens no print dialog and logs a warning once, because GTK's dialog would hold the app's main process until it closes; print with `webContents.printToPDF()` instead.
- **Windows:** `openDevTools()` does nothing but log a warning. The WinCairo inspector is not wired up yet.
- **Linux and Windows:** Bunmaska adds no handling of its own for `alert()`, `confirm()`, `prompt()` and file inputs. What happens is whatever that WebKit build does by default, and we haven't documented it per OS yet. Test them there, or have main show a [`dialog`](#dialog) over IPC when you need a predictable result.

### `webContents.printToPDF`

- **macOS:** resolves to the PDF bytes of **one page** as tall as the whole document, drawn with screen styles: no `@media print`, no page breaks, and backgrounds always print. Electron paginates (Letter, 1 cm margins, print styles), so a multi-page report differs. Options such as page size and margins are ignored (TypeScript flags them).
- **Linux:** works in any desktop language. WebKitGTK prints through GTK's file printer to a temporary PDF file, paginated with print styles, and Bunmaska reads the bytes back. A failed print rejects with WebKit's error. Options are ignored, as on macOS.
- **Windows:** engine-blocked. Rejects with `UnsupportedPlatformError`. WinCairo has no PDF export at all.

### `webContents.capturePage`

- **macOS and Linux:** resolves to a [`NativeImage`](/docs/api/native-image) of the visible part of the page. A `rect` argument is ignored (TypeScript flags it). To capture part of the page, crop the result with `crop()`.
- **Windows:** engine-blocked. Rejects with `UnsupportedPlatformError`. WinCairo can only take a snapshot from inside the page's own process, which Bunmaska can't reach from the app.

### `webContents.sendInputEvent`

Sends a real mouse or keyboard event into the page. The page sees `isTrusted === true`, which a script-dispatched event can never fake. That matters for widgets that ignore synthetic clicks.

- **macOS and Linux:** throws `UnsupportedPlatformError`.
- **Windows:** works for `mouseDown`, `mouseUp`, `mouseMove`, `keyDown`, `keyUp` and `char`. It works on a hidden window and never steals the user's focus. Any other type, such as `mouseWheel` or `mouseEnter`, throws a `TypeError`. A malformed event, such as a mouse event whose `x` isn't a finite number, also throws a `TypeError` instead of firing.

Limits on Windows:

- There are no modifier keys. A `modifiers` array is ignored (TypeScript flags it). Shift, Ctrl and Alt come from the physical keyboard, so you can't send Ctrl+A.
- `keyDown` and `keyUp` know letters, digits and these named keys, in any case: Enter (or Return), Tab, Escape (or Esc), Backspace, Space, Delete, the arrows, Home, End, PageUp and PageDown. Any other key, F1-F24 included, silently does nothing. `char` types any single character, an emoji included.
- For the keys it knows, the event carries the key's US-layout scan code, the same layout Electron uses for `KeyboardEvent.code`.
- A synthesized hover ends at once while the real mouse pointer is outside the window, so hover menus close immediately.

### `ipcMain` and `ipcRenderer`

Works on all three: `ipcMain.handle` and `on`, `event.reply`, `ipcRenderer.invoke`, `send` and `on`, and `webContents.send`. A preload written for Electron runs unchanged: `require('electron')` and `import ... from 'electron'` both resolve to Bunmaska's renderer, and the preload sees Electron's sandboxed `process`, `loaded` event included. A preload that throws, or that cannot be read or bundled, is logged on main's stderr as `Unable to load preload script <path>: ...` and the window opens without it, as in Electron. `ipcMain` is an `EventEmitter`, as in Electron. `invoke` has no timeout, a failing handler is logged in main, and the page's `invoke` rejects with Electron's `Error invoking remote method '<channel>': <Name>: <message>`.

Differences on every OS:

- **Values are copied with Electron's structured-clone rules,** carried as tagged JSON. `undefined`, `NaN`, `Date`, `RegExp`, `Map`, `Set`, `bigint`, `ArrayBuffer`, typed arrays and `Error` arrive as themselves, and a Node `Buffer` from main arrives as a `Uint8Array`, as in Electron. Two differences remain: a value sent twice in one message arrives as two copies, and a circular structure is refused instead of rebuilt.
- **`ipcRenderer.sendSync` throws.** Switch those calls to `invoke`.
- **The `event` an `ipcRenderer.on` listener receives has `sender` (the `ipcRenderer`) but no `ports`.**
- **`ipcRenderer` belongs in your preload.** Expose what the page needs with [`contextBridge`](#contextbridge), as with Electron's `contextIsolation: true`.

Who can reach your handlers:

- **macOS and Linux:** a page script can't reach `ipcRenderer` at all. It gets a `BunmaskaError` pointing at `contextBridge`.
- **Windows:** the preload is not isolated (see [`contextBridge`](#contextbridge)), so any script on the page, third-party ones included, can call your handlers and write its own `event.senderFrame`. If a window may load content you don't control, keep foreign pages out with `will-navigate`.

`event.senderFrame` names the sending page (`url`, `origin`), read from its `location` as it sent, so Electron's `validateSender(event.senderFrame)` check works. It is a snapshot, not a live `WebFrameMain`.

`MessagePort` and `postMessage` are not implemented.

### `contextBridge`

- **macOS and Linux:** your preload runs in its own isolated JavaScript world, like Electron with `contextIsolation: true`. The page can't see the preload's globals.
- **Windows:** the preload runs in the same JavaScript context as the page, like Electron with `contextIsolation: false`. WinCairo can't create a separate context without a native plugin inside the engine, which Bunmaska doesn't ship yet. `exposeInMainWorld` still works, but any script on the page, third-party ones included, can read and change what the preload sets up. Don't rely on the preload as a security boundary on Windows.

On every OS:

- Electron's rules hold: calls are synchronous, functions are proxied in both directions (so `window.api.onSomething(callback)` works), promises and errors cross, and nested objects keep their functions. Exposing `ipcRenderer` itself gives the page an empty object, as in Electron.
- Everything else is copied with structured-clone rules. Unlike Electron, a circular structure or a symbol throws, an object passed twice arrives as two copies, and DOM elements and `Blob`s arrive as empty objects. See [contextBridge](/docs/api/context-bridge#contextbridgeexposeinmainworldapikey-api).
- Calls have no timeout, as in Electron.
- The preload and the bridge run in the top frame only, not in iframes.

### `Menu` and `MenuItem`

The application menu bar and context menus work on all three. `click(menuItem, window, event)` receives the focused window, as in Electron. The `event` argument is empty: no modifier keys, no `triggeredByAccelerator`.

Checkbox and radio items toggle themselves, and their check marks follow on every OS; Linux radio items look like checkboxes. After a `MenuItem` is built, only `checked` can change. `label` and `enabled` are read-only, so to change one, build the menu again and set it again.

On macOS, an app that sets no menu gets Electron's default one once it is ready: the app, File, Edit, View and Window menus. So Cmd+Q, copy/paste and Cmd+R work out of the box. Call `Menu.setApplicationMenu` (even with `null`) before `ready` to skip it. Linux and Windows get no default menu bar, where Electron gives you one.

Roles (`copy`, `quit`, `minimize` and so on):

- **macOS:** every role works, as in Electron, including the `appMenu`, `fileMenu`, `editMenu`, `viewMenu` and `windowMenu` macros. Exceptions: "Open Recent" (`recentDocuments`) is not filled with your recent files and the Share menu stays empty.
- **Linux:** the editing roles (undo, redo, cut, copy, paste, delete, select all), the window roles (minimize, close, zoom, toggle fullscreen), the view roles (reload, devtools, zoom), `about` and `quit` work. The macOS-only roles (`hide`, `services`, `front` and so on) appear but only run your `click`, if you gave one.
- **Windows:** the window roles, the view roles and `quit` work. The editing roles and the macOS-only roles appear but only run your `click`, because WinCairo has no call for editing commands like copy and paste. `about` shows a message box with the app's name and version, as Electron does, since Windows has no about panel.

Keyboard shortcuts (`accelerator`) work on macOS only. On Linux and Windows the shortcut is neither bound nor shown next to the label, so pressing it does nothing. If you need one there today, listen for the key in your page and tell main over IPC.

`popup()`:

- On macOS and Windows, `popup()` doesn't return until the menu closes. On Linux it returns right away.
- There is no `callback` option and no `menu-will-close` event.
- `x` and `y` are relative to the window's content area and default to its top-left corner, not the mouse position. To open a context menu at the mouse, pass the position from the page's `contextmenu` event (`clientX`, `clientY`).

### `dialog`

Open, save, message and error dialogs work on all three, in both Electron forms: the `Promise` methods and the blocking `*Sync` ones.

- **macOS:** pass a window as the first argument and the dialog is a sheet on it, as in Electron. While a sheet or a window-less open or save panel is up, your main process keeps running. `showErrorBox` and the `*Sync` forms wait for the user, as Electron's do. A `showMessageBox` with no visible window (none passed, or one hidden or minimized) runs app-modal and pauses the main process too, timers, IPC and signal handlers included, until the user answers, where Electron's keeps it running: pass a visible window to get a sheet that does not block.
- **Linux:** a window passed first is accepted but ignored: the dialog opens as a separate window.
- **Windows:** every dialog, `showErrorBox` included, blocks the main process until it closes. It is modal to the window passed first, as in Electron, else to the app's active window, so the page can't open a second dialog while one is up. On Linux `showErrorBox` doesn't wait for the user, where Electron's does.
- **Linux:** file dialogs take `title` and `buttonLabel`. `showHiddenFiles` is GTK's own Ctrl+H toggle, and a message box shows no title or checkbox, because GTK's alert dialog has neither; `checkboxChecked` comes back as you passed it. `signal` closes any message box.
- **Windows:** `title`, `showHiddenFiles`, `promptToCreate` and `dontAddToRecent` work. `buttonLabel` and the message box checkbox are accepted but not shown, because the legacy dialogs Bunmaska drives have neither; `checkboxChecked` comes back as you passed it.
- **Linux:** a message box's `type` (`info`, `warning`, `error` and so on) has no effect, because GTK's alert dialog has no severity icon.
- **Windows:** message boxes can only show Windows' standard buttons, so your labels are replaced.
  - One button shows OK.
  - Two show OK/Cancel when Esc has a target (your `cancelId` is the second button, or a button is labeled "Cancel" or "No"), otherwise Yes/No, where Esc does nothing.
  - Three or more show Yes/No/Cancel. A fourth button onward can't be reached.
  - The result is still your button's index. Cancel and Esc return your `cancelId` (Electron's default: your "Cancel" or "No" button, else `0`). Yes/OK and No return your other buttons, in order, and Return picks your `defaultId` (the first button when unset). For example, `['Save', "Don't Save", 'Cancel']` shows Yes/No/Cancel and returns `0`, `1` and `2`.
- **Windows:** the folder picker ignores `defaultPath`. A save dialog's `defaultPath` can be a file name or a full file path, but not a bare folder. A file dialog that fails, rather than being cancelled, rejects with an `FFIError` (the `*Sync` form throws) instead of answering `canceled`, so a selection is never lost silently.
- **Linux and Windows:** one dialog can't pick both files and folders, so `openDirectory` wins over `openFile`, as in Electron.

### `clipboard`

Text, HTML and images work on all three.

Reads (`readText`, `readHTML`, `readImage`) return a `Promise` on every OS, where Electron's are synchronous. GTK 4 on Linux can only read the clipboard asynchronously, and Bunmaska keeps one API everywhere, so `await` your reads. On Linux a read whose owner stops answering for five seconds settles with nothing (`''` or an empty image), as Electron's read gives up. Writes stay synchronous.

`write({ text, html, image })` puts several formats on the clipboard at once, and `has(format)` checks for one. The Linux selection clipboard, RTF and bookmarks are not implemented.

### `Tray`

- **macOS:** icon, tooltip, title, context menu and the `click` event all work. When a context menu is set, clicking opens the menu, so `click` fires only when no menu is set.
- **Linux:** the icon uses StatusNotifierItem, the tray standard that KDE, Waybar, swaybar and GNOME (with the AppIndicator extension) draw.
  - When the desktop's message bus can't be reached, `new Tray()` still works but shows nothing, so the same code runs on every OS.
  - `click` fires when the desktop activates the icon. `setContextMenu` hands the menu to the panel over dbusmenu, so the panel draws it next to the icon, as Electron's does. As in Electron on Linux, after changing a menu item call `setContextMenu` again; check marks move by themselves.
  - `destroy()` removes the icon at once: each tray has its own connection to the message bus, and the panel drops the icon when it closes.
- **Windows:** icon, tooltip, left-click `click` and a right-click context menu (`TrackPopupMenu`) work. `setTitle` does nothing, because Windows tray icons have no text. Double-click is not reported as its own event. Tray and notification icons leave the notification area when the app exits, even without `destroy()`.

`click` passes Electron's `(event, bounds, position)`, with `bounds` from `getBounds()`: the icon's screen rectangle on macOS and Windows, all zeros on Linux, as in Electron. `position` is the pointer's screen position (`{ x: 0, y: 0 }` on Linux). The `event` carries no modifier keys.

### `Notification`

`new Notification({ title, body, subtitle, silent }).show()` works on all three. Those four are the only options; others such as `icon`, `actions` and `urgency` are ignored (TypeScript flags them). `silent` is honored everywhere. Changing a property after `show()` doesn't update the notification on screen. The `click` event fires when the user activates the banner or balloon. `reply` and `action` are not delivered.

- **macOS:** notifications only appear from a packaged `.app`. Under `bunmaska dev` or `bun main.ts`, nothing shows and `Notification.isSupported()` returns `false`, so check it first. The `close` event never fires.
- **Linux:** shown through libnotify. `close` fires when the user or the system dismisses the notification. `subtitle` is ignored.
- **Windows:** a basic balloon notification from the notification area. `close` fires once when it is dismissed, after `click` when the user clicks it. `subtitle` becomes the first line of the body. When there is no notification area to show it in (Explorer not running yet), `failed` fires instead of `show`. Rich notifications with buttons, images or replies are still to come.

### `nativeImage`

Loading an image (from a path, a buffer or a data URL), encoding it as PNG or JPEG, `resize` and `crop` all work on all three. `toJPEG` defaults `quality` to `92`, where Electron requires you to pass it.

- **Windows:** `toJPEG(quality)` ignores `quality` and uses the encoder's default. `.ico` files get no special handling, so which of the icon's sizes you get is up to Windows. Pass PNG or JPEG instead.
- **Every OS:** `resize` accepts Electron's `quality` hint, but it doesn't pick a different scaling algorithm.
- **macOS only:** template images (`setTemplateImage`) recolor for light and dark menu bars. Elsewhere the flag is kept but has no visible effect.

### `nativeTheme`

`shouldUseDarkColors` reads the real OS setting on all three. `themeSource` can force `'light'` or `'dark'` on all three: `shouldUseDarkColors` follows it, and setting it always emits `updated`.

- **macOS:** forcing `themeSource` also restyles your windows, and the page's `prefers-color-scheme` follows. When the user switches dark mode, `updated` fires.
- **Linux:** the dark style comes from the desktop's settings portal, which GNOME and KDE set, else from GTK's own setting or a `-dark` theme name. When the user switches dark mode, `updated` fires. Forcing `themeSource` only changes what `shouldUseDarkColors` reports. Native widgets and the page's `prefers-color-scheme` don't follow, so drive your page's theme from `shouldUseDarkColors`.
- **Windows:** forcing `themeSource` works as on Linux. When the user switches dark mode, `updated` fires; it also fires when the accent color changes, because Windows reports both as one setting.
- **Linux and Windows:** `prefersReducedTransparency` is always `false`.

### `globalShortcut`

System-wide shortcuts that fire even when your app is not focused.

- **macOS:** works, even when the app is not packaged. `register` returns `false` for `PrintScreen`, the lock keys, `F21`-`F24` and characters typed with Shift (`!`, `?`), which have no key code there, and for the media keys (below).
- **Windows:** works, `PrintScreen` and the lock keys included. A character typed with Shift (`!`, `?`, `Plus`) registers as Shift plus its key on a US keyboard, as in Electron.
- **Linux:** works under X11 only. Linux desktops run on one of two display systems, X11 or Wayland, and Ubuntu and Fedora default to Wayland. Under Wayland, `isSupported()` is `false`, `register` returns `false` and nothing is grabbed, even through XWayland. Supporting Wayland means asking the desktop for permission through its global-shortcuts portal, which Bunmaska doesn't do yet. Check the return value of `register` and offer an in-app shortcut as a fallback. Under X11, shortcuts fire regardless of NumLock and CapsLock.
- **Every OS:** media and volume keys (`MediaPlayPause`, `VolumeUp` and friends) parse. Windows (`RegisterHotKey` media VKs) and Linux X11 (`XF86Audio*` keysyms) can grab them. Carbon cannot grab those NX_SYSDEFINED keys, so `register` returns `false` for them on macOS. The numpad keys and `Insert` work. An accelerator that can't be parsed makes `register` return `false` instead of throwing.

### `shell`

`openExternal`, `openPath`, `showItemInFolder` and `beep` work on all three.

- **Linux:** `showItemInFolder` opens the folder that contains the item, but can't highlight the item itself.
- **macOS and Windows:** `showItemInFolder` quietly does nothing for a path it can't use: an empty path on macOS, and on Windows a relative path or one containing a double quote. Pass an absolute path, for example from `path.resolve`.
- **Every OS:** `openExternal` resolves to `true` or `false` instead of rejecting, and takes no options. It needs a full URL with a scheme, such as `https://...` or `mailto:...`. A bare file path or program name resolves to `false`, and so does a `file:` URL that would start a program (an executable, script, app bundle, installer or shortcut, or a file on another host), which Electron would launch. Open files with `shell.openPath`.

`trashItem` is not implemented on any OS.

### `protocol`

Serve your own URL scheme, such as `app://`, from the main process, so bundled files load without a local HTTP server.

- **macOS and Linux:** works.
- **Windows:** engine-blocked. WinCairo has no way to plug in a custom URL scheme. `protocol.handle` still registers without an error, but requests to the scheme are never served, and creating a window while a scheme is registered logs a warning. On Windows, load your files with `loadFile` instead.

On every OS:

- Custom schemes only. `handle` throws `InvalidArgumentError` for `http`, `https`, `file` and the other schemes WebKit serves itself. Electron can intercept those. WebKit can't.
- Register the scheme before you create the window that uses it. A web view reads the list of schemes once, when it is created.
- The handler works as in Electron: it gets the page's `Request` (method, headers, body) and returns a `Response` or a `Promise` of one, whose status, headers and body reach the page. There is no `net.fetch`: use Bun's `fetch` or `new Response(Bun.file(path))`.
- A body is read whole before it is served, not streamed, so answer large media with ranges (`206`).
- Return `undefined` or throw and the request fails with a network error.

`registerSchemesAsPrivileged` is accepted, so startup code runs, but the privileges are not applied (it logs a warning). Per-session protocols are not implemented.

### `screen`

Listing displays with their bounds, scale factor and multi-monitor positions works on all three. Coordinates start at the top-left corner of the primary display.

`screen` is an `EventEmitter`. `display-added`, `display-removed` and `display-metrics-changed` fire when the backend notices a change (AppKit screen-parameter notifications, GTK's monitor `items-changed`, Win32 display-change). On Linux, a resolution or scale change fires `display-metrics-changed` too.

- **macOS:** `getCursorScreenPoint()` and `workArea` (the screen minus the menu bar and Dock) are real, and so are `rotation` and `internal`.
- **Windows:** `getCursorScreenPoint()` and `workArea` (the screen minus the taskbar) are real, and every window and display coordinate is in DIPs, as in Electron, with each display's own `scaleFactor`. With displays at different scales, a display's top-left keeps its pixel position, where Electron lines displays up edge to edge in DIPs, so positions on a display other than the primary can differ from Electron's. `rotation` is always `0` and `internal` is always `false`. Moving or auto-hiding the taskbar fires `display-metrics-changed` with `workArea`.
- **Linux:**
  - `getCursorScreenPoint()` always returns `{ x: 0, y: 0 }`.
  - `workArea` equals `bounds`, so desktop panels are not subtracted.
  - `rotation` is always `0` and `internal` is always `false`.
  - GTK 4 has no primary monitor, so `getPrimaryDisplay()` returns the first one.
  - Display ids come from the monitor's connector (such as `HDMI-A-1`), so they survive another monitor being plugged in or removed.
  - Fractional scale factors such as `1.5` need GTK 4.14 or later. Older GTK reports a whole number.

### `powerMonitor`

The `suspend`, `resume`, `lock-screen`, `unlock-screen`, `on-ac` and `on-battery` events work, plus `getSystemIdleTime`, `getSystemIdleState`, `isOnBatteryPower` and the `onBatteryPower` getter. There is still no `shutdown` event and no thermal state.

- **Linux:** sleep and lock events need systemd-logind, Linux's login manager, on the system message bus. Without it, those four stay silent. Battery queries and `on-ac` / `on-battery` read sysfs; sysfs is read every two seconds, and only while you listen for `on-ac` or `on-battery`. `getSystemIdleTime()` is always `0`, so `getSystemIdleState` reports `'unknown'`, or `'locked'` when logind says the session is locked.
  - `suspend` is best-effort. Bunmaska doesn't ask the system to wait for it, so the event can arrive after the machine wakes. Don't count on it to finish work before the lid closes.
  - `lock-screen` and `unlock-screen` follow the lock state logind keeps for your session, which GNOME, KDE and logind-aware lockers such as swaylock set. Lock screens that lock without telling logind don't trigger them, so test on the desktops you target before relying on these events.
- **Windows:** idle time comes from `GetLastInputInfo`. Battery state comes from `GetSystemPowerStatus`. `on-ac` / `on-battery` fire when `PBT_APMPOWERSTATUSCHANGE` reports a switch; Windows repeats that message as the charge drops, and the repeats fire nothing. Windows sometimes refuses the lock listener, usually when the app starts right at login. Bunmaska then logs a warning, and `lock-screen` and `unlock-screen` stay silent until the app restarts; `getSystemIdleState` still answers `'locked'`, because it checks the desktop each time it is asked.
- **macOS:** idle time comes from CoreGraphics; battery from IOKit. `on-ac` / `on-battery` fire when the power source changes: IOKit reports it, nothing polls.

### `systemPreferences`

The members apps call at startup, each only on the OSes Electron has it on.

- **macOS:** `getMediaAccessStatus`, `askForMediaAccess`, `isTrustedAccessibilityClient`, `getUserDefault` and `getAccentColor` work.
- **Windows:** `getMediaAccessStatus` answers `granted`, as Electron does on Windows before Windows 10's camera and microphone switches.
- **Linux and Windows:** `getAccentColor` throws `ERR_NOT_SUPPORTED` for now, and no `accent-color-changed` or `color-changed` events fire.
- **Every OS:** colors other than the accent color, `setUserDefault`, the notification members and Touch ID are not implemented.

### `powerSaveBlocker`

`start`, `stop` and `isStarted` work on all three. `start()` always returns an id, even when nothing native happens, so your code never has to handle `-1`.

- **macOS and Windows:** both `prevent-app-suspension` and `prevent-display-sleep` work. They block idle sleep only, as in Electron: closing the lid or choosing Sleep still puts the machine to sleep.
- **Linux:** both types do the same thing: they ask the desktop to hold off the screen saver and idle sleep. Without a desktop that answers (`org.freedesktop.ScreenSaver`), `start()` returns an id and does nothing.

### `safeStorage`

`isEncryptionAvailable`, `encryptString` and `decryptString` work. Strings are encrypted with AES-256-GCM, so a tampered blob makes `decryptString` throw instead of returning garbage.

- **macOS:** the key lives in the Keychain.
- **Windows:** the key is sealed with DPAPI, Windows' built-in per-user encryption. It is stored as `safestorage.<app.getName()>.key` in the folder `BUNMASKA_HOME` names, or in `.bunmaska` in the user's home folder when that isn't set. A name with characters other than letters, digits, `.`, `_` and `-` is escaped and gets a short hash.
- **Linux:** the key lives in the desktop keyring, through libsecret.
  - With no Secret Service (such as GNOME Keyring or KWallet) running or startable on the session bus, `isEncryptionAvailable()` returns `false` and `encryptString` / `decryptString` throw.
  - If the keyring is locked, the first `encryptString` or `decryptString` waits for the user to unlock it, and your main process is frozen until they do. If they dismiss the prompt, the call throws and the key is left alone; the next call asks again.

On every OS:

- **One key per `app.getName()`.** Two apps that share a name share a key. Alpha builds kept one key for every Bunmaska app; when an app's own key cannot open a blob, `decryptString` tries that old key, so blobs sealed by alpha builds still decrypt (encrypt them again to move them to the app's own key).
- **A per-app key is not access control.** On Linux and Windows any process running as the same user can read it, and on macOS any app the user lets through the Keychain prompt can. Electron documents the same limit on Windows. Treat `safeStorage` as protection against other users and a stolen disk, not against other apps.
- **There is no plaintext fallback.** Without a keyring, Electron falls back to a weak built-in key. Bunmaska refuses and throws instead. Blobs are Bunmaska's own format and can't be read by Electron.

### `session`

There is one session, `session.defaultSession`. `fromPartition('')` returns it; any other partition throws rather than share its cookies, and `fromPath` is not implemented. Reading `session.webRequest` throws too: WebKit has no request interception, so set a Content-Security-Policy with a `<meta>` tag instead.

- **Permissions:** `setPermissionRequestHandler` decides camera and microphone requests on macOS, and every request on the [Blink engine](/docs/concepts/engine#the-blink-engine-experimental); without one, WebKit prompts. On Linux and Windows the engine never asks the app (WebKitGTK denies by default), so the handler goes unheard and Bunmaska logs that once. `setPermissionCheckHandler` is accepted and never called.
- **Preloads:** `registerPreloadScript({ type: 'frame', filePath })` and Electron's older `setPreloads` add preloads that run in every window created afterwards, before its own, as electron-log's `log.initialize()` expects. A `service-worker` registration is kept but never runs.

- **Every OS:** `setUserAgent` sets the User-Agent for windows created after the call. Use `webContents.setUserAgent` for a window that already exists. `getUserAgent()` returns the engine's own User-Agent until you set one, as Electron does, so `${ses.getUserAgent()} MyApp/1.2` keeps WebKit's tokens.
- **macOS and Linux:** `cookies.get`, `set` and `remove` work, matching cookies the way browsers do (RFC 6265).
  - `httpOnly` and `secure` are kept.
  - `sameSite` isn't supported: `set` ignores it (TypeScript flags it) and `get` doesn't report it. On macOS, every cookie you set is stored as `lax`.
  - `cookies.set` defaults `path` to `/`, not the URL's directory.
- **Windows:** every `cookies` method rejects with `UnsupportedPlatformError`. WinCairo has no way to read or write a single cookie; it can only delete them all.
- **`clearStorageData()`:**
  - macOS and Linux clear all website data: cookies, caches, local storage, IndexedDB and the rest. Pages that are still open keep their in-memory cache until they reload.
  - Windows clears cookies and Cache API storage (`caches`), plus local storage, IndexedDB, service workers and the HTTP cache through WinCairo's removers for them, which are not yet verified on a real Windows machine (an engine without them clears only the first two). The session storage of windows still open is not cleared.
  - On every OS, passing the `origin` or `storages` options rejects rather than quietly clearing everything.
- **macOS, in development:** every Bunmaska app you run unpackaged (`bunmaska dev`, `bun main.ts`) shares one cookie jar and one set of web storage, across all your projects, because they all run as the same `bun` process. Logins and `localStorage` from one project show up in another. A packaged `.app` gets its own.
- **Windows:** cookies and web storage live in a `WebKit` folder under `app.getPath('userData')`, one per app, as Electron keeps them under `userData`. As in Electron, set a custom `userData` path before the app is ready.

### `autoUpdater`

Your app can update itself on all three OSes. It doesn't use Squirrel, the update framework Electron relies on. Updating takes three steps.

1. **Check.** `checkForUpdates()` fetches `update.json` from your update feed and compares versions. As in Electron, a newer version starts downloading on its own (set `autoUpdater.autoDownload = false` to call `downloadUpdate()` yourself).
2. **Download and verify.** The app accepts only an update it can prove came from you.
   - **Setup:** `bunmaska keygen` makes a key pair, and `bunmaska build --update --update-key <private key>` signs each release.
   - **Check:** the app checks a signature on `update.json`, before it announces the update, and one on the downloaded file, against the public key you pass to `setFeedURL({ url, publicKey })`. The file's size and hash must also equal the ones listed in the signed `update.json`, and its name and channel must be the ones your app was built with.
   - **Why:** a hacked or spoofed update server can't push its own code to your users, or another app or channel signed with the same key. A feed without valid signatures is refused.
3. **Install.** `quitAndInstall()` quits your app, then a small helper program swaps in the new version and starts it. If any step of the swap fails, the helper starts the old version again, so users are never left without a working app.

What to know before you ship:

- The install step is tested piece by piece, but our CI doesn't run a complete live update on a real install yet. Test your own update path end to end.
- `quitAndInstall()` can only replace the app layouts `bunmaska build` produces: the macOS `.app`, the Linux `.tar.gz` folder and the Windows portable folder. Anywhere else it throws without quitting. That includes `bunmaska dev`, `bun main.ts`, and a `.deb` install, whose files belong to the system's package manager. Ship `.deb` updates through your apt repository instead.
- The swap renames the folder your app lives in, so the user needs write access to it. If they don't have it (the app runs from a mounted disk image, from macOS's App Translocation, or from `C:\Program Files`), the app refuses the download and `quitAndInstall()` throws without quitting, both with an `error` that says to move the app.
- A downloaded update is installed only by `quitAndInstall()`. Electron also installs it the next time the app starts; Bunmaska downloads it again on the next check instead.
- `checkForUpdates()` rejects, and emits `error`, while the app's version is `0.0.0`. That is what `app.getVersion()` returns when your `package.json` has no `version`. An app that can't tell its own version would reinstall the same update forever, so set `version`.
- Each feed folder serves one OS and CPU architecture. If its `update.json` is for another OS or architecture, `checkForUpdates()` rejects and emits `error`. Host one folder per OS and architecture, and point `setFeedURL` at the matching one.
- The feed URL must be `https`. Plain `http` is allowed for `localhost` only, for testing.
- A `before-quit`, window `close` or `will-quit` listener that cancels the quit keeps the app running. The helper waits and installs once the app does exit.
- `before-quit-for-update` is not emitted. `update-downloaded` passes Electron's `(event, releaseNotes, releaseName, releaseDate, updateURL)`, where `releaseNotes` is empty and the date is when the download finished.
- The feed is Bunmaska's own `update.json`, so `update-electron-app`, update.electronjs.org and `electron-updater` feeds don't work. Electron's `headers` option is not supported; a token in the feed URL's query string is kept on every request.

The full publishing flow is on the [autoUpdater page](/docs/api/auto-updater) and in [Building & Distribution](/docs/building#auto-updates).

### Accelerator strings and `app.getPath`

Accelerator strings such as `CmdOrCtrl+Shift+K` parse the same way on all three. `CmdOrCtrl` means Command on macOS and Control elsewhere. Whether a shortcut actually fires depends on where you use it: see [`Menu`](#menu-and-menuitem) and [`globalShortcut`](#globalshortcut).

`app.getPath` resolves every name it supports on all three. On Linux the user folders (`desktop`, `documents`, `downloads` and so on) come from the XDG settings, so localized folder names work. `recent` and `assets` are not supported.

### `requestSingleInstanceLock`

- **macOS and Linux:** works like Electron. A second launch passes its arguments, working directory and `additionalData` to the first instance as a `second-instance` event, never before `ready`.
- **Windows:** the lock itself is a plain file. The hand-off that fires `second-instance` in the first copy goes over a Unix domain socket (a local socket file), which hasn't been tested on Windows, and it is asynchronous there: quit with `app.quit()` or `app.exit()`, which wait for it, not `process.exit()`. A lock left by a crashed copy is judged by its process id, so a reused id can lock the app out until the lock file in `userData` is deleted. If you rely on `second-instance`, for example to focus your window or open a file the user double-clicked, test it on Windows before you ship.

## Why some things can't work on an OS

These gaps aren't laziness. The platform underneath doesn't offer the piece Bunmaska would need.

### Windows: WinCairo is missing three entry points

WinCairo's programming interface lacks three things other WebKit builds have:

- **A custom URL scheme handler,** so `protocol` can't serve `app://` and friends.
- **PDF export.** The call macOS uses exists only in Apple's WebKit, so `printToPDF` has nothing to call.
- **A page snapshot from the app's side.** WinCairo's only snapshot calls run inside the web page's own process, which the app can't reach, so `capturePage` has nothing to call.

We confirmed each one by reading the list of functions `WebKit2.dll` exports. They become possible only if WinCairo adds them upstream.

The same interface explains two smaller Windows gaps. It can delete all cookies but not read or write one, which is why `session.cookies` rejects. It has no call for editing commands, which is why the copy and paste menu roles do nothing.

### Linux: the desktop owns window placement

GTK 4 removed the calls that let an app move its own window, and Wayland forbids it outright. The desktop decides where windows go and doesn't tell the app. That is why `setPosition`, `center`, the `x` and `y` of `getBounds`, the `move` event and `setAlwaysOnTop` don't work on Linux.

## Still to do

Gaps inside modules that already ship. We're filling them. Gaps mentioned above but not listed here, such as `sendInputEvent` on macOS and Linux, native parent/modal windows, `trashItem`, `MessagePort`, session partitions and `printToPDF` options, have no date yet.

**Every OS**

- `reply` and `action` events for notifications.
- Richer `webContents` events.

**macOS**

- The `close` event for notifications.
- Media and volume keys for `globalShortcut` (Carbon cannot grab them).

**Linux**

- A real `getSystemIdleTime` (today it is always `0`).
- Global shortcuts under Wayland (today `register` returns `false` there).
- Menu keyboard shortcuts.
- The cursor position and the work area in `screen`.
- Your app's name and version in the about dialog.
- `render-process-gone` when a page's web process dies.

**Windows**

- A test of `window.open` popups and the page's `window.close()`.
- DevTools (not wired up yet).
- `render-process-gone` when a page's web process dies.
- Menu keyboard shortcuts.
- An isolated world for the preload (engine-blocked: WinCairo has no content-world API).
- JPEG quality in `nativeImage`.
- Rich notifications.
- Modifier keys and more keys in `sendInputEvent`.
- A test of the single-instance lock.
- Continuous `move` and `resize` events while the user drags.

## Where Bunmaska behaves differently from Electron

Differences in behavior today, on every OS unless noted. Some are by design, like async clipboard reads. Others are on the list to fix. Each is also documented on its API page.

- **IPC copies like structured clone, but without identity.** A value sent twice in one message arrives as two copies, and a circular structure is refused. `ipcRenderer.sendSync` throws. See [ipcRenderer](/docs/api/ipc-renderer#ipcrenderersendchannel-args).
- **`contextBridge` can't copy circular structures or symbols, and DOM elements and `Blob`s arrive as empty objects**, and `ipcRenderer` exists only in the preload on macOS and Linux.
- **Pages and preloads never get Node.** `nodeIntegration: true` is ignored with a warning, and every preload runs sandboxed, whatever `sandbox` says. On macOS and Linux `contextIsolation: false` is ignored too; on Windows the preload always shares the page's world.
- **`process.versions.chrome` is `undefined`**, in main and in preloads: there is no Chromium to report.
- **`executeJavaScript` results are copied as JSON copies them**, so a `Map` arrives as `{}`, where IPC values are structured-cloned.
- **`protocol.handle` serves custom schemes only**, and reads a `Response` body whole instead of streaming it. Electron can intercept `http`, `https` and `file`.
- **The default application menu exists on macOS only.** Linux and Windows get no menu bar until you set one.
- **`app.quit()` runs no `beforeunload` handlers.** Only main-process listeners and window `close` listeners can cancel it.
- **The `ready` event passes no arguments.**
- **`app.setPath` does not require the folder to exist.**
- **On macOS and Windows, `getPreferredSystemLanguages()` returns a single entry**, the same value as `getLocale()`.
- **`BrowserWindow.fromId` returns `undefined`** for an unknown id, not `null`.
- **`width` and `height` size the outer window on macOS and Windows**, as in Electron, but `useContentSize` works on macOS only: Linux always sizes the content area, and Windows always the outer window.
- **A frameless window drags from `--app-region: drag`**, a CSS custom property, because WebKit drops Electron's `-webkit-app-region`. Declare both. See [Frameless windows](/docs/concepts/frameless-windows).
- **URL schemes and launch at login are registered at build time, not at runtime.** `app.setAsDefaultProtocolClient` returns `false` and `app.setLoginItemSettings` does nothing; on macOS declare schemes in `mac.protocols`.
- **`process.resourcesPath` is `app.getAppPath()`**, the folder your files ship to, not a `resources` folder holding `app.asar`. A packaged app's `__dirname` is your entry's folder on the build machine: `loadFile` and preloads map it onto the shipped files, your own `fs` calls do not. See [Paths in a packaged app](/docs/building#paths-in-a-packaged-app).
- **`dialog` methods ignore the parent window on Linux.** On Linux `showErrorBox` doesn't block. On Windows a save dialog's `defaultPath` can't be a bare folder.
- **On macOS, a message box with no visible window pauses the main process** until the user answers it, timers and IPC included; Electron keeps running. Pass a visible window to get a sheet, which does not block.
- **`clipboard`, `shell` and `nativeImage` work in the main process only.** Call them there and expose what the page needs through IPC. Clipboard reads return Promises.
- **`shell.openExternal` resolves `true` or `false`** instead of rejecting on failure.
- **`cookies.set` defaults `path` to `/`**, not the URL's directory.
- **`safeStorage` has no plaintext fallback**, and its blobs are Bunmaska's own format, so Electron can't read them.
- **`autoUpdater` reads Bunmaska's own signed feed**, not Squirrel's or `electron-updater`'s, and `before-quit-for-update` is not emitted.
- **`MenuItem` properties are read-only** after construction, except `checked`.
- **A `setWindowOpenHandler` handler always gets `frameName: ''`**, `features` only on macOS, and no `postBody`.
- **A cancelled load still emits `did-fail-load` with `-3`**, where Electron emits only `did-fail-provisional-load`. There is no `will-redirect`.
- **`ready-to-show` fires when the first page's document is ready**, not at its first paint, which a hidden WebKit page never does.
- **A page's `window.close()` asks the window's `close` listeners first**; Electron closes without asking.
- **A page without a `<title>` leaves the window's title as it was**; Electron names a `file:` page after its file.
- **macOS: main-process timers and I/O pause while AppKit runs a loop of its own.** Bun's event loop and AppKit share one thread, so while the user holds a menu open, live-resizes a window, or a `Menu.popup`, a `*Sync` dialog or a message box without a window is up, your `setTimeout`/`setInterval` callbacks, socket and child-process data wait until it closes. Native callbacks still run (a menu click, a message from the page), but whatever they `await` waits too. While nothing happens on screen, main-process timers fire with up to ~125 ms granularity (see the [changelog](/docs/changelog)). Electron keeps Node's loop running in both cases. Work that must not stall belongs in a Bun `Worker`.

## Accepted but ignored, or refused

So that Electron startup code runs, a few calls are accepted and do nothing. Each logs one warning, the first time it is called:

- `app.commandLine.appendSwitch` and `appendArgument`. They are Chromium switches; `hasSwitch` and `getSwitchValue` still read them back.
- `app.disableHardwareAcceleration()`, `app.enableSandbox()` and `app.setAboutPanelOptions()`.
- `app.setAsDefaultProtocolClient()`, `removeAsDefaultProtocolClient()` and `isDefaultProtocolClient()`, which return `false`: schemes are registered when the app is built (`mac.protocols` on macOS).
- `app.setLoginItemSettings()`; `getLoginItemSettings()` reports an app that is not a login item.
- `win.setIcon()` (a window shows the packaged app's icon), `win.setMenu(menu)` on Linux and Windows (a window shows the application menu, never one of its own) and `webContents.setVisualZoomLevelLimits()` (pinch zoom follows WebKit's default).
- `session.setPermissionRequestHandler()` on Linux and Windows, where the engine never asks the app, and `session.setPermissionCheckHandler()` everywhere.
- `crashReporter.start()`. The rest of `crashReporter` answers as if no crash ever happened.
- `protocol.registerSchemesAsPrivileged()`.

Hooks that would leave your app exposed or broken if they silently did nothing throw a `BunmaskaError` with code `ERR_NOT_SUPPORTED` instead: `session.webRequest`, and a named partition in `session.fromPartition()` or `webPreferences.partition`.

## Not implemented yet

Four of Electron's modules are not built yet, though nothing rules them out. They import, so code that only reaches them on some platforms runs, and using one throws a `BunmaskaError` with code `ERR_NOT_SUPPORTED`:

- `MessageChannelMain` (message ports between main and pages). Use `ipcMain` and `ipcRenderer` channels.
- `webFrameMain` (a page's frames as main-process objects). Each view has one frame; an IPC event's `senderFrame` gives its `url` and `origin`.
- `ServiceWorkerMain` (a page's service workers from main).
- `ShareMenu` (the macOS share menu).

## Out of scope by design

Bunmaska doesn't bundle Chromium, and these features are not planned. Most belong to Chromium itself. That's deliberate:

`BaseWindow` / `BrowserView` / `WebContentsView` / `View` / `ImageView` and the `<webview>` tag (several views inside one window) · Node in the page (`nodeIntegration`, `@electron/remote`) · `desktopCapturer` · `net` / `netLog` · `webRequest` / proxy · crash reports (`crashReporter` is accepted and does nothing) · `contentTracing` · `sharedTexture` · `utilityProcess` · `TouchBar` · `inAppPurchase` · Chrome extensions · `pushNotifications` · Web Serial / WebHID / WebUSB.

For two of them, Bun already has the replacement. Instead of `net`, use `fetch` in the main process. Instead of `utilityProcess`, use `Bun.spawn` or a `Worker`. Using one of these modules throws an error that says so, with the replacement when there is one.

> If a cell you need is <span class="st st-partial" role="img" aria-label="partial"></span>, <span class="st st-blocked" role="img" aria-label="engine-blocked"></span>, or listed under "Still to do", now you know, before you've ported half your app. That's the whole reason this page exists.
