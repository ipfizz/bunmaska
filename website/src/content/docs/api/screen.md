---
title: "screen"
description: "Enumerate displays and read screen geometry and the cursor position in the Bunmaska main process - the drop-in equivalent of Electron's screen module, minus the DIP conversions."
order: 18
---

Retrieve information about connected displays and their geometry. `screen` is the Bunmaska equivalent of Electron's `screen` module: a main-process singleton that enumerates displays and exposes their bounds, work area, scale factor, rotation, and a few other fields.

Process: Main

`screen` is an `EventEmitter`. Display geometry comes from AppKit's `NSScreen` (plus CoreGraphics for rotation and the built-in flag) on macOS, GTK4's `GdkMonitor` model on Linux, and `EnumDisplayMonitors` + `GetMonitorInfoW` + `GetDpiForMonitor` on Windows (displays, bounds, work area, and scale factor). Every OS reports bounds in DIPs, as Electron does; on Windows, with displays at different scales, each display's top-left keeps its pixel position (see the [parity page](/docs/migrating/parity#screen)). Hot-plug and metrics changes emit `display-added`, `display-removed` and `display-metrics-changed`.

```ts
import { app, BrowserWindow, screen } from 'bunmaska';

app.whenReady().then(() => {
  const primary = screen.getPrimaryDisplay();
  const { width, height } = primary.workAreaSize;
  const win = new BrowserWindow({ width, height });
  win.loadURL('https://example.com');
});
```

> Coordinates are top-left-origin screen points (matching Electron), with the primary display at `(0, 0)`. AppKit counts from the bottom-left, so the macOS backend flips its rects for you.

## Methods

### `screen.getAllDisplays()`

Returns `Display[]` - every display currently connected. On a real host this always contains at least one entry.

```ts
import { screen } from 'bunmaska';

for (const display of screen.getAllDisplays()) {
  console.log(display.id, display.bounds, display.scaleFactor);
}
```

### `screen.getPrimaryDisplay()`

Returns `Display` - the OS's primary display. On macOS this is the display with the menu bar (`CGDisplayIsMain`); on Linux, GTK4 removed the primary-monitor concept, so the first enumerated monitor (index 0) is treated as primary.

```ts
import { screen } from 'bunmaska';

const primary = screen.getPrimaryDisplay();
console.log(`Primary is ${primary.size.width}x${primary.size.height} @ ${primary.scaleFactor}x`);
```

### `screen.getDisplayNearestPoint(point)`

* `point` `Point`

Returns `Display` - the display whose bounds contain `point`, or the geometrically nearest one (by squared distance to the rect's nearest edge) if no display contains it.

```ts
import { screen } from 'bunmaska';

const display = screen.getDisplayNearestPoint({ x: 1920, y: 200 });
console.log('nearest display id:', display.id);
```

Multi-monitor origins are real on all three platforms, so this is exact across monitors.

### `screen.getDisplayMatching(rect)`

* `rect` `Rectangle`

Returns `Display` - the display with the largest area of overlap with `rect`; on a tie, the first one listed. A rect that overlaps no display falls back to the display nearest its center.

```ts
import { screen } from 'bunmaska';

const display = screen.getDisplayMatching({ x: 100, y: 100, width: 800, height: 600 });
console.log('window will live on display:', display.id);
```

### `screen.getCursorScreenPoint()`

Returns `Point` - the current cursor position in top-left screen coordinates.

> **Real on macOS and Windows, a stub on Linux.** macOS reads `NSEvent.mouseLocation`, Windows the live cursor. Linux returns `{ x: 0, y: 0 }`: the GTK4 pointer position requires a surface + seat + device that this read-only enumeration backend does not hold (and Wayland does not hand out a global position at all).

```ts
import { screen } from 'bunmaska';

const point = screen.getCursorScreenPoint(); // real on macOS and Windows; { x: 0, y: 0 } on Linux
```

## Events

The bootstrap starts observing once the app is ready. Listeners receive Electron's argument order: an empty `event` object, then the `Display` (and a `metrics` string array for metrics changes).

### Event: 'display-added'

Emitted when a display appears. The listener is `(event, display)`.

### Event: 'display-removed'

Emitted when a display disappears. The listener is `(event, display)`.

### Event: 'display-metrics-changed'

Emitted when an existing display's `bounds`, `workArea`, `scaleFactor` or `rotation` changes. The listener is `(event, display, metrics)`, where `metrics` is a string array of the fields that changed.

```ts
import { screen } from 'bunmaska';

screen.on('display-added', (_event, display) => {
  console.log('plugged in', display.id, display.bounds);
});
screen.on('display-metrics-changed', (_event, display, metrics) => {
  console.log(display.id, 'changed', metrics);
});
```

On Linux, a display's id comes from its connector (such as `HDMI-A-1`), so plugging another monitor in or out keeps the other displays' ids, and a resolution or scale change fires `display-metrics-changed`. On Windows, moving or auto-hiding the taskbar fires it with `['workArea']`, and a scale changed while the app was in the background is picked up when the app is activated again, as in Chromium.

## Structures

### `Display`

A connected display. Mirrors a subset of Electron's `Display`:

* `id` number - `CGDirectDisplayID` on macOS; on Linux a number derived from the monitor's connector name (`HDMI-A-1`), so it survives hot-plugging; on Windows one derived from the monitor handle, stable for the session.
* `bounds` `Rectangle` - display position and size in top-left screen coordinates.
* `workArea` `Rectangle` - the usable area excluding OS chrome: the menu bar and Dock on macOS (`NSScreen.visibleFrame`), the taskbar on Windows (`rcWork`). **On Linux `workArea` equals `bounds`** - GTK4's `GdkMonitor` has no work-area/strut API.
* `size` `Size` - `{ width, height }` derived from `bounds`.
* `workAreaSize` `Size` - `{ width, height }` derived from `workArea` (so identical to `size` on Linux).
* `scaleFactor` number - device-pixel ratio (≥ 1). Fractional scales (say `1.5`) are reported as such on Windows and GTK 4.14 or later; older GTK reports a whole number, and macOS reports AppKit's `1` or `2`, as Electron does.
* `rotation` number - degrees clockwise. _macOS_ only reports real values (`CGDisplayRotation`); on Linux and Windows this is always `0`.
* `internal` boolean - true for a built-in panel. _macOS_ only (`CGDisplayIsBuiltin`); on Linux and Windows this is always `false`.

### `Point`

* `x` number
* `y` number

### `Size`

* `width` number
* `height` number

### `Rectangle`

* `x` number
* `y` number
* `width` number
* `height` number

## Not in Bunmaska (yet)

Compared to Electron's `screen`, these are missing:

* **DIP/physical conversion methods** - `screenToDipPoint`, `dipToScreenPoint`, `screenToDipRect`, and `dipToScreenRect` are absent. (These are Windows-only or Windows/Linux-only in Electron; Bunmaska does not implement them on any backend, including Windows.)
* **`getCursorScreenPoint()` on Linux** - stubbed to `{0,0}` (see above).
* **A real `workArea` on Linux** - equal to `bounds`; the panel inset is not subtracted there.
* **Extra `Display` fields** - Electron's `Display` also carries `label`, `colorSpace`, `colorDepth`, `depthPerComponent`, `displayFrequency`, `monochrome`, `accelerometerSupport`, `touchSupport`, and `maximumCursorSize`. Bunmaska's `Display` exposes only the geometry-and-essentials subset listed above. Additionally, `rotation` is macOS-only and `internal` is macOS-only.
