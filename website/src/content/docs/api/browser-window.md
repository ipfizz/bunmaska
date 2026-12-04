---
title: "BrowserWindow"
description: "Create and control top-level application windows in the Bunmaska main process - the drop-in equivalent of Electron's BrowserWindow."
order: 2
---

Create and control top-level application windows. `BrowserWindow` is Bunmaska's drop-in equivalent of Electron's class of the same name: it extends Node's `EventEmitter`, owns a `WebContents` for all page-related operations, and is backed by `NSWindow` on macOS, a GTK4 `GtkWindow` on Linux, and a Win32 `HWND` on Windows.

Like Electron, create windows once the `app` `ready` event has fired. (Bunmaska starts the platform on demand if you create one earlier, where Electron throws.)

```ts
// In the main process.
import { app, BrowserWindow } from 'bunmaska';

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 800, height: 600 });
  win.loadURL('https://github.com');
  // Or a local file:
  // win.loadFile('index.html');
});
```

## Constructor

### `new BrowserWindow([options])`

Creates a new window. All options are optional; unspecified options fall back to Electron's defaults (`800x600`, titled with the app's name, shown immediately, resizable). On macOS and Windows a new window opens centered, as in Electron; Linux leaves placement to the desktop.

The supported `options` are a deliberately small subset of Electron's `BrowserWindowConstructorOptions`:

- `width` number - the window's outer width in pixels, frame included, as in Electron. Default `800`.
- `height` number - the window's outer height in pixels, title bar included. Default `600`.
- `useContentSize` boolean - _macOS:_ `width` and `height` size the web page instead of the window, as in Electron. A frameless window's page is the whole window either way. Linux always sizes the content area (GTK4 does not report the frame), and Windows always sizes the outer window. Default `false`.
- `title` string - initial window title. Default: the app's name (`app.getName()`), as in Electron. A page's `<title>` replaces it, see [`page-title-updated`](#event-page-title-updated).
- `show` boolean - show the window immediately on creation. Default `true`.
- `resizable` boolean - whether the user can resize the window. Default `true`.
- `frame` boolean - draw the OS frame/title bar. `false` opens a frameless window.
- `fullscreen` boolean - open in fullscreen. Default `false`.
- `autoHideMenuBar` boolean - _Linux, Windows:_ start with the menu bar hidden. Unlike Electron, pressing Alt does not bring it back. Default `false`.
- `x`, `y` number - the window's top-left corner, applied only when both are given (Linux ignores them, as it does `setPosition`).
- `center` boolean - center the window, when `x` and `y` are not given. macOS and Windows windows open centered anyway.
- `minWidth`, `minHeight` number - as `setMinimumSize`.
- `alwaysOnTop` boolean - as `setAlwaysOnTop(true)`.
- `opacity` number - as `setOpacity`.
- `webPreferences.partition` string - only `''`, the default session. Bunmaska has one session, so a named partition throws a `BunmaskaError` (`ERR_NOT_SUPPORTED`) rather than quietly sharing its cookies and storage.
- `webPreferences.devTools` boolean - `false` keeps the inspector shut: `webContents.openDevTools()` does nothing, as in Electron. Default `true`.
- `webPreferences` object - per-window renderer preferences. The other supported key is `preload`: a path (a relative one resolves against [`app.getAppPath()`](/docs/api/app#appgetapppath)) to a script run before the page's own scripts, in the top frame only - in an isolated world on macOS and Linux (Electron's `contextIsolation: true`), in the page world on Windows (see [contextBridge](/docs/api/context-bridge)). It is read and bundled synchronously at construction, so an Electron preload runs unchanged: `require('electron')`, `import`, TypeScript and Electron's sandboxed `process` all work. As in Electron, a preload that cannot be read or bundled, or that throws as it runs, is logged on main's stderr as `Unable to load preload script <path>: ...` and the window opens without it. `bunmaska build` pre-bundles the preload for a packaged app; see [Building](/docs/building#what-ships-with-the-executable) for which files it finds.

```ts
import { join } from 'node:path';
import { BrowserWindow } from 'bunmaska';

const win = new BrowserWindow({
  width: 1024,
  height: 768,
  title: 'My App',
  frame: false,
  webPreferences: {
    // Electron's idiom (`__dirname` works too): the same path in dev and in a packaged app.
    preload: join(import.meta.dir, 'preload.js'),
  },
});
```

The rest of Electron's `BrowserWindowConstructorOptions` (exported under that name too) type-checks, so Electron code compiles, but Bunmaska ignores it: `icon`, `backgroundColor`, `transparent`, `titleBarStyle`, `parent`, `modal` and the like, and every `webPreferences` key except `preload`, `devTools`, `partition` and `sandbox` (which only the [Blink engine](/docs/concepts/engine#the-blink-engine-experimental) reads: `sandbox: false` lets a Blink window load remote pages). Two of those would change what the page can reach, so they log a warning instead of passing silently: `nodeIntegration: true` (pages never get Node) and, on macOS and Linux, `contextIsolation: false` (the preload stays isolated, so expose its API with `contextBridge`). See [Not in Bunmaska (yet)](#not-in-bunmaska-yet).

## Methods

Objects created with `new BrowserWindow` have the following instance methods.

### `win.loadURL(url)`

`loadURL(url: string): Promise<void>`

Navigates the window's web contents to a URL (remote `http(s)://` or local `file://`). Same as [`webContents.loadURL`](/docs/api/web-contents#contentsloadurlurl): the promise resolves when the page has finished loading and rejects if it fails to load.

```ts
const win = new BrowserWindow();
await win.loadURL('https://example.com');
```

### `win.loadFile(filePath[, options])`

`loadFile(filePath: string, options?: LoadFileOptions): Promise<void>`

Loads a local HTML file into the window's web contents. Delegates to `webContents.loadFile` (same behavior and options), so a relative path resolves against [`app.getAppPath()`](/docs/api/app#appgetapppath), as in Electron, and the resolved path is percent-encoded before becoming a `file://` URL - spaces, `#`, or `?` in the file name load correctly. Put a route fragment in `options.hash`, not inside `filePath`. Returns the same promise as `loadURL`.

The optional `options` mirror Electron:

- `hash` string - URL fragment appended after `#` (e.g. a hash-router route).
- `query` object - query params as a `Record<string, string>`, serialized to a query string.
- `search` string - a raw query string; takes precedence over `query`.

```ts
const win = new BrowserWindow();
win.loadFile('index.html');

// With a hash-router route and query params:
win.loadFile('app.html', { hash: '/settings', query: { theme: 'dark' } });
```

### `win.setTitle(title)`

`setTitle(title: string): void`

Changes the title of the native window.

```ts
win.setTitle('Editing - untitled.txt');
```

### `win.getTitle()`

`getTitle(): string`

Returns the current title of the native window. As in Electron, the window takes the page's title as it changes, unless a [`page-title-updated`](#event-page-title-updated) listener prevents it, and `setTitle` sets it until the page's title next changes.

```ts
console.log(win.getTitle());
```

### `win.setSize(width, height)`

`setSize(width: number, height: number): void`

Resizes the window to `width` by `height` - the outer window (frame) size, as in Electron. On macOS the top-left corner stays anchored. On Linux it sets the GTK default (content) size, not the outer frame. There is no `animate` argument.

```ts
win.setSize(1280, 720);
```

### `win.getSize()`

`getSize(): [number, number]`

Returns the window's `[width, height]` in pixels (derived from `getBounds()`).

```ts
const [w, h] = win.getSize();
```

### `win.getBounds()`

`getBounds(): { x: number; y: number; width: number; height: number }`

Returns the window's bounds as a rectangle - Electron's contract: the real on-screen **frame**, with `x`/`y` in global **top-left** screen coordinates. On macOS this is read from AppKit's window frame, so it reflects where the user actually dragged the window, not just where you last placed it. On Windows a minimized window reports the bounds it will restore to. _Linux_ reports `x`/`y` as `0` (GTK4/Wayland forbid introspecting global window coordinates), so treat position as size-only there.

```ts
const { x, y, width, height } = win.getBounds();
```

### `win.setBounds(bounds)`

`setBounds(bounds: { x: number; y: number; width: number; height: number }): void`

Moves and resizes the window to the given frame rectangle, in global top-left coordinates. Full on macOS and Windows. On _Linux_ only the size is applied - GTK4 removed programmatic positioning and Wayland forbids clients moving themselves, so position stays with the compositor.

```ts
win.setBounds({ x: 100, y: 80, width: 1280, height: 720 });
```

### `win.setPosition(x, y)`

`setPosition(x: number, y: number): void`

Moves the window so its top-left corner sits at `(x, y)` in screen pixels, keeping its size. Full on macOS and Windows; a deliberate no-op on _Linux_ (compositor-owned placement, as above). No `animate` argument.

```ts
win.setPosition(100, 80);
```

### `win.getPosition()`

`getPosition(): [number, number]`

Returns the window's `[x, y]` top-left position (derived from `getBounds()`, so the Linux caveat applies).

```ts
const [x, y] = win.getPosition();
```

### `win.setResizable(resizable)`

`setResizable(resizable: boolean): void`

Enables or disables user resizing. On macOS this flips the `NSResizableWindowMask` style bit; on Linux it calls `gtk_window_set_resizable`.

```ts
win.setResizable(false);
```

### `win.isResizable()`

`isResizable(): boolean`

Returns whether the window is user-resizable (tracked from the constructor option and `setResizable`).

```ts
if (!win.isResizable()) { /* ... */ }
```

### `win.setMinimumSize(width, height)`

`setMinimumSize(width: number, height: number): void`

Constrains the window's minimum size, frame included, as in Electron (Windows enforces it through `WM_GETMINMAXINFO`). _Linux_ constrains the content size.

```ts
win.setMinimumSize(400, 300);
```

### `win.getMinimumSize()`

`getMinimumSize(): [number, number]`

Returns the window's minimum `[width, height]`, or `[0, 0]` if none was set.

```ts
const [minW, minH] = win.getMinimumSize();
```

### `win.setOpacity(opacity)`

`setOpacity(opacity: number): void`

Sets window opacity, clamped to `[0, 1]` (`1` = fully opaque). Backed by `-[NSWindow setAlphaValue:]` on macOS and `gtk_widget_set_opacity` on Linux, and wired on Windows too. (Unlike Electron, where `setOpacity` is a no-op on Linux.)

```ts
win.setOpacity(0.85);
```

### `win.getOpacity()`

`getOpacity(): number`

Returns the last-set opacity in `[0, 1]`.

```ts
console.log(win.getOpacity()); // 0.85
```

### `win.center()`

`center(): void`

Centers the window on the current screen. Works on macOS and Windows; on _Linux_ this is a deliberate no-op, since GTK4 removed programmatic positioning and Wayland forbids clients from moving themselves (the compositor places the window).

```ts
win.center();
```

### `win.show()`

`show(): void`

Shows the window and brings it to the front. Emits `show` (and, via the focus path, may emit `focus`).

```ts
const win = new BrowserWindow({ show: false });
win.once('ready-to-show', () => win.show());
```

### `win.hide()`

`hide(): void`

Hides the window. Emits `hide`.

```ts
win.hide();
```

### `win.isVisible()`

`isVisible(): boolean`

Returns whether the window is currently visible. On Windows a minimized window reports `false`.

```ts
if (win.isVisible()) win.hide();
```

### `win.focus()`

`focus(): void`

Gives the window keyboard focus and brings it forward. As in Electron, a hidden window stays hidden; on macOS the call also activates the app.

```ts
win.focus();
```

### `win.isFocused()`

`isFocused(): boolean`

Returns whether the window is the key/active window.

```ts
if (win.isFocused()) { /* ... */ }
```

### `win.minimize()`

`minimize(): void`

Minimizes the window to the Dock/taskbar.

```ts
win.minimize();
```

### `win.isMinimized()`

`isMinimized(): boolean`

Returns whether the window is minimized.

```ts
if (win.isMinimized()) win.restore();
```

### `win.restore()`

`restore(): void`

Restores the window from a minimized state.

```ts
win.restore();
```

### `win.maximize()`

`maximize(): void`

Maximizes (macOS: zooms) the window. On macOS it no-ops if already zoomed.

```ts
win.maximize();
```

### `win.unmaximize()`

`unmaximize(): void`

Restores the window from a maximized state.

```ts
win.unmaximize();
```

### `win.isMaximized()`

`isMaximized(): boolean`

Returns whether the window is maximized (macOS: zoomed).

```ts
console.log(win.isMaximized());
```

### `win.setFullScreen(flag)`

`setFullScreen(flag: boolean): void`

Enters or leaves fullscreen mode. On macOS this toggles native fullscreen (only when the state actually needs to change); on Linux it calls `gtk_window_fullscreen` / `unfullscreen`.

```ts
win.setFullScreen(true);
```

### `win.isFullScreen()`

`isFullScreen(): boolean`

Returns whether the window is in fullscreen mode.

```ts
if (win.isFullScreen()) win.setFullScreen(false);
```

### `win.setAlwaysOnTop(flag)`

`setAlwaysOnTop(flag: boolean): void`

Sets whether the window floats above other windows. Works on macOS (`-[NSWindow setLevel:]`, floating level) and Windows. On _Linux_ this is a best-effort no-op - GTK4 dropped the keep-above hint and offers no portable client API.

```ts
win.setAlwaysOnTop(true); // honored on macOS and Windows, no-op on Linux
```

### `win.removeMenu()` _Linux, Windows_

Removes this window's menu bar. Each Linux and Windows window shows a copy of the [application menu](/docs/api/menu#menusetapplicationmenumenu); after `removeMenu` this one stops showing it. On macOS the menu bar belongs to the app, so this does nothing, as in Electron.

### `win.setMenu(menu)` _Linux, Windows_

* `menu` Menu | null

`setMenu(null)` is `removeMenu()`. Bunmaska has no per-window menus, so passing a menu shows the application menu again (with a one-time warning); set the bar's contents with `Menu.setApplicationMenu`. Does nothing on macOS.

### `win.setMenuBarVisibility(visible)` _Linux, Windows_

Shows or hides this window's menu bar. `win.isMenuBarVisible()` reports whether it shows.

### `win.setAutoHideMenuBar(hide)` _Linux, Windows_

While `hide` is `true` the menu bar stays hidden. Unlike Electron, Alt does not reveal it. `win.isMenuBarAutoHide()` reads it back.

### `win.close()`

`close(): void`

Tries to close the window, routing through the same path as the user clicking the title-bar close button. A `close` listener may veto it via `event.preventDefault()`. If not vetoed, the `closed` event fires and the window is destroyed.

The page's own `window.close()` closes its window the same way, so a `close` listener can veto it too (Electron closes without asking). WebKit allows it for a page opened by script or one with a single history entry. On Windows this is unverified.

```ts
win.on('close', (e) => {
  if (hasUnsavedChanges) e.preventDefault();
});
win.close();
```

### `win.destroy()`

`destroy(): void`

Force-closes the window without consulting `close` listeners. The `closed` event still fires.

```ts
win.destroy();
```

### `win.isDestroyed()`

`isDestroyed(): boolean`

Returns whether the window has been closed/destroyed. Once it is `true`, the methods that reach the native window or page throw `TypeError: Object has been destroyed`, as in Electron, and the `webContents` methods that return a Promise reject with it. A few getters that only read stored state (`isResizable()`, `getOpacity()`, `webContents.getZoomFactor()` and the like) keep answering. Drop your reference on `closed`.

```ts
if (!win.isDestroyed()) win.focus();
```

## Static methods

### `BrowserWindow.getAllWindows()`

`static getAllWindows(): BrowserWindow[]`

Returns all open windows in creation order.

```ts
import { BrowserWindow } from 'bunmaska';

for (const win of BrowserWindow.getAllWindows()) {
  win.close();
}
```

### `BrowserWindow.fromId(id)`

`static fromId(id: number): BrowserWindow | undefined`

Returns the window with the given `id`, or `undefined` if none. Note: unlike Electron (which returns `null`), the miss value here is `undefined`.

```ts
const win = BrowserWindow.fromId(1);
win?.focus();
```

### `BrowserWindow.fromWebContents(webContents)`

`static fromWebContents(webContents: WebContents): BrowserWindow | null`

Returns the open window that owns `webContents`, or `null`. Handy in an IPC handler, where you hold `event.sender`.

```ts
import { BrowserWindow, ipcMain } from 'bunmaska';

ipcMain.on('window:minimize', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize();
});
```

### `BrowserWindow.getFocusedWindow()`

`static getFocusedWindow(): BrowserWindow | null`

Returns the focused window, or `null` when none of this app's windows is focused.

```ts
BrowserWindow.getFocusedWindow()?.webContents.reload();
```

## Events

`BrowserWindow` is an `EventEmitter`. The following events are emitted.

### Event: 'closed'

Emitted when the window has been closed. After receiving it, remove your reference to the window and stop using it.

```ts
win.on('closed', () => {
  console.log('window gone');
});
```

### Event: 'close'

Returns: `event` - an object with `preventDefault()` and a `defaultPrevented` getter.

Emitted when the window is about to close - from `close()`, the close button, or `app.quit()` closing every window. Calling `event.preventDefault()` vetoes the close and keeps the window open (and, during `app.quit()`, cancels the whole quit). This is the hook for "unsaved changes?" prompts.

```ts
win.on('close', (event) => {
  if (hasUnsavedWork()) {
    event.preventDefault();
  }
});
```

### Event: 'focus'

Emitted when the window gains focus. (Also drives `app`'s `browser-window-focus`.)

```ts
win.on('focus', () => console.log('focused'));
```

### Event: 'blur'

Emitted when the window loses focus. (Also drives `app`'s `browser-window-blur`.) As in Electron, a sheet, a dialog or a menu opened over the window does not blur it on macOS: focus follows the main window, not the key window, so `isFocused()` can be `false` while a dialog is up without a `blur`.

```ts
win.on('blur', () => console.log('blurred'));
```

### Event: 'show'

Emitted when the window is shown.

### Event: 'hide'

Emitted when the window is hidden.

### Event: 'resize'

Emitted after the window has been resized, including by maximizing or entering fullscreen.

### Event: 'move'

Emitted after the window has been moved - a user drag or a programmatic `setPosition`/`setBounds`. _macOS and Windows_: Linux never emits it (window position is compositor-owned under GTK4/Wayland).

### Event: 'maximize'

Emitted when the window is maximized. Fires on all three platforms (macOS via the window delegate).

### Event: 'unmaximize'

Emitted when the window leaves a maximized state. Fires on all three platforms.

### Event: 'minimize'

Emitted when the window is minimized: by `win.minimize()` on every OS, and when the user minimizes it everywhere except under Wayland, which never tells an app (on Linux it needs X11 and GTK 4.12 or later). Under Wayland `isMinimized()` follows your own calls.

### Event: 'restore'

Emitted when the window is restored from a minimized state, with the same Linux limits as `minimize`. Under Wayland a window the user brings back emits `restore` when it gets focus.

### Event: 'ready-to-show'

Emitted when the page can be displayed without a visual flash, once. A hidden WebKit page is never painted, so Bunmaska fires it when the first page's document is ready (`dom-ready`), without waiting for slow images or scripts; a first load that fails fires it too, so a hidden window still appears. The standard pattern is to construct with `show: false` and show on this event.

```ts
const win = new BrowserWindow({ show: false });
win.once('ready-to-show', () => win.show());
win.loadURL('https://example.com');
```

### Event: 'page-title-updated'

Returns:

* `event` Event
* `title` string
* `explicitSet` boolean - always `true`.

Emitted when the page's `<title>` or `document.title` changes; the window then takes the title. Calling `event.preventDefault()` keeps the window's own title. A page without a title leaves the window's title as it was.

```ts
const win = new BrowserWindow({ title: 'Notes' });
win.on('page-title-updated', (event) => event.preventDefault()); // always "Notes"
```

## Properties

### `win.id` _Readonly_

A process-unique `number` identifying the window, matching Electron's `BrowserWindow.id`. Used as the key for `BrowserWindow.fromId`.

```ts
const win = new BrowserWindow();
console.log(win.id); // e.g. 1
```

### `win.webContents` _Readonly_

The `WebContents` this window owns. All page-related operations (navigation, IPC, JS execution) go through it. See the WebContents reference for its methods and events.

```ts
const win = new BrowserWindow();
win.webContents.on('did-finish-load', () => {
  win.webContents.executeJavaScript('document.title');
});
```

## Not in Bunmaska (yet)

Bunmaska implements the window-management core but omits large swaths of Electron's `BrowserWindow` surface. Notable gaps:

- **`setContentBounds` / `getContentBounds` / `getNormalBounds`** - the content-bounds variants. (`setPosition`/`getPosition`/`setBounds`/`getBounds` are documented above: real frame geometry on macOS and Windows, size-only on Linux where GTK4/Wayland leaves placement to the compositor.)
- **`setContentSize` / `getContentSize` / `getMaximumSize` / `setMaximumSize`** - only the minimum-size pair and `setSize` are wired.
- **`setMovable` / `setMinimizable` / `setMaximizable` / `setClosable` / `setFocusable`** and their getters - the constraint setters beyond `setResizable` are absent.
- **`setBackgroundColor` / `getBackgroundColor`, `setHasShadow` / `hasShadow`, `setVibrancy`** - no appearance/material APIs.
- **`setProgressBar`, `flashFrame`, `setSkipTaskbar`, `setKiosk` / `isKiosk`** - taskbar/dock and kiosk controls are not implemented, and neither are per-window menus: `setMenu` with a menu shows the application menu. `setIcon` is accepted and does nothing (a window shows the packaged app's icon); the first call logs a warning.
- **`capturePage`, `getNativeWindowHandle`, `getMediaSourceId`, `moveTop` / `moveAbove`, `setAspectRatio`** - missing.
- **Parent/child & modal windows** - no `parent`/`modal` constructor options, and no `setParentWindow` / `getParentWindow` / `getChildWindows`. The one window tied to another is a `window.open` popup, which closes with its opener (see [`setWindowOpenHandler`](/docs/api/web-contents#contentssetwindowopenhandlerhandler)).
- **macOS tabbing, Touch Bar, simple-fullscreen, represented file, traffic-light positioning, content protection** - none of the macOS-only flair (`setSimpleFullScreen`, `addTabbedWindow`, `setTouchBar`, `setRepresentedFilename`, `setWindowButtonVisibility`, `setContentProtection`, …) is wired.
- **`BrowserWindow.fromBrowserView`** and the other `BrowserView` statics - there is no `BrowserView`.
- **Events** - `enter-full-screen` / `leave-full-screen`, `moved` (the throttled variant; plain `move` is emitted on macOS and Windows), `will-resize` / `resized`, `always-on-top-changed`, and the various platform-specific gesture events (`swipe`, `rotate-gesture`, `app-command`, …) are not emitted. The implemented set is the lifecycle list above.
- **Constructor options** - beyond the documented keys (plus `webPreferences.preload`, `devTools`, `partition` and `sandbox`), the rest of `BrowserWindowConstructorOptions` (e.g. `backgroundColor`, `transparent`, `parent`, `modal`, `titleBarStyle`, the rest of the `webPreferences` bag) type-checks but is ignored. Preloads always run isolated on macOS and Linux, whatever `contextIsolation` says.

If you need one of these, it's genuinely not there - not hidden behind a flag.
