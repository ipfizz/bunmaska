---
title: "Tray"
description: "Add an icon, tooltip, title, and context menu to the system status bar / notification area (main process)."
order: 11
---

`Tray` adds an icon to the system status bar (macOS menu bar), notification area (Linux), or notification area / system tray (Windows). In Bunmaska the native status item is created eagerly in the constructor and reconfigured through forwarding methods, and the class extends Node's `EventEmitter` so the listener API (`on`/`once`/…) matches Electron's contract.

Platform support is uneven and honest about it:

- **macOS** - fully wired to a real `NSStatusItem`. Works un-bundled (`bun main.ts`). Icon, tooltip, title, context menu, and the `click` event all function.
- **Linux** - a `StatusNotifierItem` exported over D-Bus (KDE, the GNOME AppIndicator extension, Waybar, swaybar, etc. draw the icon). When no session bus is reachable, the tray is an **inert no-op** rather than a throw - so cross-platform code can construct a `Tray` safely everywhere. `setContextMenu` serves the menu over `com.canonical.dbusmenu`, and the panel draws it next to the icon. As in Electron on Linux, call `setContextMenu` again after changing a menu item; check marks move by themselves. Each tray has its own bus connection, so `destroy()` removes the icon from every panel at once.
- **Windows** - wired to the notification area via `Shell_NotifyIcon`. Icon, tooltip, left-click `click`, and a right-click context menu (`TrackPopupMenu` at the cursor) all function. The menu takes the foreground so a click elsewhere closes it, which also leaves no focused window for its window roles (`minimize`, `close` and the like) to act on. `setTitle` is a no-op (Windows tray icons have no inline text). Double-click is not surfaced as its own event. When the app exits, its icons leave the notification area even without `destroy()`, as in Electron.

```ts
import { app, Menu, Tray } from 'bunmaska';

let tray: Tray | null = null;

app.whenReady().then(() => {
  tray = new Tray('/path/to/iconTemplate.png');
  const contextMenu = Menu.buildFromTemplate([
    { label: 'Item1', type: 'radio' },
    { label: 'Item2', type: 'radio' },
  ]);
  tray.setToolTip('This is my application.');
  tray.setContextMenu(contextMenu);
});
```

## Constructor

### `new Tray(image)`

- `image` string | [NativeImage](/docs/api/native-image) - a filesystem path, or a NativeImage.

Creates a status item and shows the icon immediately. `image` is a filesystem path or a `NativeImage` (a NativeImage is written to a temp PNG the native backends load by path); there is no `guid` parameter. A bad or unreadable path does not crash: Windows shows its stock application icon instead, and elsewhere no icon is set (on macOS, a bad path passed to `setImage` keeps the icon it had). On macOS, an icon whose file name ends in `Template` (`iconTemplate.png`, `iconTemplate@2x.png`), or a `NativeImage` with `isTemplateImage()` true, is applied as a [template image](/docs/api/native-image#imagesettemplateimageoption), so the menu bar recolors it for light/dark mode, as in Electron.

```ts
import { Tray } from 'bunmaska';

const tray = new Tray('/path/to/iconTemplate.png');
```

## Methods

### `tray.setToolTip(toolTip)`

- `toolTip` string

Sets the hover text for the tray icon. No-op after `destroy()`.

```ts
tray.setToolTip('Syncing - 3 items left');
```

### `tray.setTitle(title)` _macOS, Linux_

- `title` string

Sets the text shown next to the icon in the macOS status bar. On Linux this maps to the SNI `Title`. On Windows it is a no-op - tray icons there have no inline text. Note the simplified signature: Bunmaska does **not** accept Electron's `options.fontType` argument. No-op after `destroy()`.

```ts
tray.setTitle('42');
```

### `tray.setImage(image)`

- `image` string | [NativeImage](/docs/api/native-image) - a filesystem path, or a NativeImage.

Replaces the icon. Accepts a path string or a `NativeImage`, as the constructor does. No-op after `destroy()`.

```ts
tray.setImage('/path/to/active-iconTemplate.png');
```

### `tray.setContextMenu(menu)`

- `menu` [Menu](/docs/api/menu) | null

Attaches a context menu (shown on click) or clears it with `null`. No-op after `destroy()`.

On **macOS** this installs a real `NSMenu`. On **Windows** a right-click opens the menu at the cursor. On **Linux** the panel draws the menu from `com.canonical.dbusmenu` when the user right-clicks the icon. It never throws, so the same code runs on every platform.

```ts
import { Menu } from 'bunmaska';

const menu = Menu.buildFromTemplate([
  { label: 'Open', click: () => openWindow() },
  { type: 'separator' },
  { label: 'Quit', role: 'quit' },
]);
tray.setContextMenu(menu);
```

### `tray.getBounds()`

Returns `Rectangle` - the icon's position and size in screen coordinates, measured from the top-left of the primary display, as in Electron. A menu bar app uses it to place its window under the icon. _Linux_ can't tell where the panel draws the icon, so there it returns all zeros, as Electron does; so does a destroyed tray. On _Windows_ the values are in DIPs, like the rest of the `screen` coordinates.

### `tray.destroy()`

Removes the status item. Idempotent - calling it more than once is safe, and every other method becomes a no-op afterward.

```ts
tray.destroy();
```

### `tray.isDestroyed()`

Returns `boolean` - whether `destroy()` has been called.

```ts
if (!tray.isDestroyed()) {
  tray.setToolTip('still here');
}
```

## Events

### Event: 'click'

Emitted when the tray icon is activated, with Electron's `(event, bounds, position)`: `bounds` is what [`getBounds()`](#traygetbounds) returns, and `position` is the pointer's screen position, from [`screen.getCursorScreenPoint()`](/docs/api/screen) (`{ x: 0, y: 0 }` on Linux). The `event` is an empty object (no modifier keys).

Platform nuance: on **macOS**, when a context menu is set, AppKit consumes the click to present the menu, so `click` fires only when no menu is set. On **Linux**, the host's `Activate` action (usually a left click) drives `click`. On **Windows**, a left-click on the tray icon drives `click` (right-click and double-click are not surfaced).

```ts
tray.on('click', (_event, bounds) => {
  win.setPosition(bounds.x, bounds.y + bounds.height);
});
```

## Not in Bunmaska (yet)

Compared with Electron's `Tray`, the following are not implemented:

- **`guid` constructor parameter** - no UUID-based icon identity / position persistence.
- **`click` event details** - the `event` carries no modifier keys.
- **`right-click` / `double-click` / `middle-click` events** - deferred until a real event source is wired.
- **All mouse and drag events** - `mouse-up`, `mouse-down`, `mouse-enter`, `mouse-leave`, `mouse-move`, `drop`, `drop-files`, `drop-text`, `drag-enter`, `drag-leave`, `drag-end` are not emitted.
- **`setPressedImage(image)`** _(macOS)_ - no pressed-state icon.
- **`getTitle()`** - title is write-only; there is no getter.
- **`setIgnoreDoubleClickEvents()` / `getIgnoreDoubleClickEvents()`** - not implemented.
- **`popUpContextMenu()` / `closeContextMenu()`** - no programmatic menu pop-up/dismiss.
- **`getGUID()`** - no GUID support, so nothing to return.
- **Windows balloon / focus members** - `displayBalloon`, `removeBalloon`, `focus`, `balloon-*` events, etc. are not implemented, even though the Windows tray icon itself (via `Shell_NotifyIcon`) is now supported.
