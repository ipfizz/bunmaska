---
title: "app"
description: "The application lifecycle controller in Bunmaska - a drop-in equivalent of Electron's app for managing readiness, quitting, paths, locale, the single-instance lock, and macOS desktop integration."
order: 1
---

Process: Main

The `app` module controls your application's event lifecycle. In Bunmaska it is the drop-in equivalent of Electron's `app`: it tracks readiness, coordinates a clean quit, resolves the standard special directories, reports name/version/locale, manages the single-instance lock, and exposes the macOS desktop bits (dock, hide/show, about panel, badge). It extends Node's `EventEmitter`, so the full listener API (`on` / `once` / `addListener` / `removeListener` / `emit` / …) matches Electron's contract.

`app` is a singleton - import it; do not construct it.

```ts
import { app } from 'bunmaska'

app.whenReady().then(() => {
  // create windows here
})
```

## Methods

### `app.whenReady()`

Returns `Promise<void>` - resolves once the app is ready to create windows. The first call starts the native bootstrap on the next tick, so `app.setName()` or `app.setPath()` later in the same tick still shape the default menu and the profile; if the app is already ready it resolves immediately. If the native start fails, the promise rejects and the next call tries again.

```ts
import { app, BrowserWindow } from 'bunmaska'

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 800, height: 600 })
  win.loadURL('https://bun.sh')
})
```

### `app.isReady()`

Returns `boolean` - `true` if the `ready` event has already fired. A method, matching Electron (you can also `await app.whenReady()`).

```ts
if (!app.isReady()) {
  await app.whenReady();
}
```

### `app.quit([exitCode])`

* `exitCode` Integer (optional) - defaults to `0`.

Tries to close every window, then quits - Electron's sequence:

1. `before-quit` is emitted. `preventDefault()` cancels the quit.
2. Every open window is closed as if its close button were clicked, so each window's `close` listeners run. Any one of them calling `preventDefault()` cancels the quit (windows that already closed stay closed, as in Electron). `window-all-closed` is not emitted along the way.
3. `will-quit` is emitted. `preventDefault()` cancels the quit and the app keeps running, run loop included.
4. `quit` is emitted with the exit code, the native run loop stops, and the process exits.

A cancelled quit leaves the app free to quit again later, and a second call while a quit is already running is ignored. A listener that throws (a quit event's, or a window's `close` / `closed`) does not stop the quit: as in Electron its error is reported as an uncaught exception and the sequence goes on. The same sequence runs for the `quit` menu role on every platform, and on macOS for Cmd+Q, the Dock's Quit and logout.

Note: unlike Electron, Bunmaska's `quit()` does not run web-page `beforeunload`/`unload` handlers as a veto path; the veto comes from your main-process `before-quit` / `will-quit` listeners and the windows' `close` listeners.

```ts
import { app } from 'bunmaska'

app.on('before-quit', (event) => {
  if (hasUnsavedWork()) {
    event.preventDefault() // keep the app alive
  }
})

app.quit()
```

### `app.exit([exitCode])`

* `exitCode` Integer (optional) - defaults to `0`.

Exits with `exitCode` without asking: every window is destroyed at once (its `closed` event fires, its `close` listeners never run, so nothing can veto), `quit` is emitted with the exit code, the native run loop stops and the process exits. `before-quit` and `will-quit` are not emitted, as in Electron. Calling it from a quit listener ends that quit with this exit code.

```ts
import { app } from 'bunmaska'

app.exit(1)
```

### `app.relaunch([options])`

* `options` Object (optional)
  * `args` string[] (optional) - defaults to this launch's arguments (`process.argv` minus the executable).
  * `execPath` string (optional) - defaults to the current executable.

Relaunches the app when the current instance exits. As in Electron, this does not quit on its own - call `app.quit()` or `app.exit()` afterwards to actually restart.

```ts
import { app } from 'bunmaska'

app.relaunch({ args: process.argv.slice(1).concat(['--relaunch']) })
app.exit(0)
```

### `app.getAppPath()`

Returns `string` - the application directory: in a packaged app, the folder `bunmaska build` ships your files to (`Contents/Resources` inside a macOS `.app`, the executable's folder elsewhere); otherwise the directory of the nearest `package.json` above the entry script, or the current working directory if there is none. Relative `loadFile` and preload paths resolve against it, and `process.resourcesPath` is the same folder (see [Building](/docs/building#paths-in-a-packaged-app)).

```ts
import { app } from 'bunmaska'

console.log(app.getAppPath())
```

### `app.getPath(name)`

* `name` string - one of: `home`, `appData`, `userData`, `sessionData`, `temp`, `exe`, `module`, `desktop`, `documents`, `downloads`, `music`, `pictures`, `videos`, `logs`, `crashDumps`.

Returns `string` - a path to the special directory associated with `name`, honoring any override set via `setPath`. An unknown name throws `InvalidArgumentError`. `exe` and `module` are both the executable, as in Electron. On Linux the user folders (`desktop`, `documents`, `downloads`, `music`, `pictures`, `videos`) come from the `XDG_*_DIR` variables or `~/.config/user-dirs.dirs`, so localized folder names resolve correctly.

Bunmaska supports the common subset of Electron's names. It does **not** support `recent` (Windows-only in Electron anyway) or `assets`.

```ts
import { app } from 'bunmaska'
import { join } from 'node:path'

const dbFile = join(app.getPath('userData'), 'app.db')
```

### `app.setPath(name, path)`

* `name` string - one of the names accepted by `getPath`.
* `path` string

Overrides the path returned by `getPath` for a given name. Throws `InvalidArgumentError` for an unknown name or a relative path. Unlike Electron, Bunmaska does not check that the directory exists (Electron throws) - create it yourself if needed.

```ts
import { app } from 'bunmaska'

app.setPath('userData', '/tmp/my-app-data')
```

### `app.setAppLogsPath([path])`

* `path` string (optional) - a custom absolute path for your logs.

Sets the directory used for `getPath('logs')`. Called without an argument, it sets `logs` back to the platform default (`~/Library/Logs/<name>` on macOS, a `logs` folder inside `userData` elsewhere). A relative path throws `InvalidArgumentError`.

```ts
import { app } from 'bunmaska'

app.setAppLogsPath('/var/log/my-app')
```

### `app.getName()`

Returns `string` - the application name: the `setName` override if set, otherwise `productName` (falling back to `name`) from the app's `package.json`, otherwise `bunmaska-app`.

Which `package.json`: under the dev runner, the nearest one above the entry script; in a packaged app, the one in the folder `bunmaska build` ships your files to. `bunmaska build` writes that one with your project's `name`, `productName` and `version` (the build name stands in if your project names nothing), so a packaged app answers with the same name as in dev, and its `userData` folder stays where dev put it.

```ts
import { app } from 'bunmaska'

console.log(app.getName())
```

### `app.setName(name)`

* `name` string

Overrides the application name. This also changes the `userData` directory name, since that is derived from the app name.

```ts
import { app } from 'bunmaska'

app.setName('My Great App')
```

### `app.getVersion()`

Returns `string` - the application version from the app's `package.json` (the same one `getName` reads), or `0.0.0` without one. `autoUpdater.checkForUpdates()` refuses to run while the version is `0.0.0`.

```ts
import { app } from 'bunmaska'

console.log(app.getVersion())
```

### `app.getLocale()`

Returns `string` - the current application locale as a normalized BCP-47 tag.

```ts
import { app } from 'bunmaska'

console.log(app.getLocale()) // e.g. 'en-US'
```

### `app.getSystemLocale()`

Returns `string` - the system locale. In Bunmaska this matches `getLocale()` (there is a single resolved host locale rather than Electron's separate Chromium/OS sources).

```ts
import { app } from 'bunmaska'

console.log(app.getSystemLocale())
```

### `app.getLocaleCountryCode()`

Returns `string` - the two-letter country/region code of the current locale, or `''` if it cannot be determined.

```ts
import { app } from 'bunmaska'

console.log(app.getLocaleCountryCode()) // e.g. 'US'
```

### `app.getPreferredSystemLanguages()`

Returns `string[]` - the user's preferred languages, most-preferred first. On Linux they come from `$LANGUAGE` / `$LANG`; on macOS and Windows this is `[app.getLocale()]` for now (the OS preference list is not read yet).

```ts
import { app } from 'bunmaska'

console.log(app.getPreferredSystemLanguages()) // e.g. ['en-US', 'fr-FR']
```

### `app.setActivationPolicy(policy)` _macOS_

* `policy` string - `'regular'`, `'accessory'`, or `'prohibited'`.

Sets the macOS activation policy. A call before `ready` holds through startup, so a menu bar app can set `'accessory'` at the top of its main file. No-op off macOS.

```ts
import { app } from 'bunmaska'

app.setActivationPolicy('accessory') // hide from the Dock
```

### `app.hide()` _macOS_

Hides all application windows without minimizing them. No-op off macOS.

```ts
import { app } from 'bunmaska'

app.hide()
```

### `app.show()` _macOS_

Shows application windows after they were hidden with `hide()`. No-op off macOS.

```ts
import { app } from 'bunmaska'

app.show()
```

### `app.isHidden()` _macOS_

Returns `boolean` - `true` if the application is hidden. Always `false` off macOS.

```ts
import { app } from 'bunmaska'

if (app.isHidden()) app.show()
```

### `app.isActive()` _macOS_

Returns `boolean` - `true` if the application is the active (focused) app. Always `false` off macOS.

```ts
import { app } from 'bunmaska'

console.log(app.isActive())
```

### `app.showAboutPanel()`

Shows the platform's standard about panel: AppKit's on macOS, and on Linux a GTK about dialog with your app's name and version. Windows has no standard about panel, so it shows a message box with the name and version, as Electron does.

```ts
import { app } from 'bunmaska'

app.showAboutPanel()
```

### `app.setAboutPanelOptions(options)`

* `options` Object - Electron's about panel options.

Accepted so Electron startup code runs, but the panel can't be customized: it keeps the platform defaults. The first call logs a warning.

### `app.setBadgeCount([count])` _macOS_

* `count` Integer (optional) - defaults to `0`. `0` hides the badge.

Sets the app's badge count. On macOS this is shown on the dock tile. The value is always cached for `getBadgeCount` regardless of platform. Returns `boolean` - whether it was actually displayed (`false` off macOS).

```ts
import { app } from 'bunmaska'

app.setBadgeCount(3)
```

### `app.getBadgeCount()` _macOS_

Returns `Integer` - the last badge count set via `setBadgeCount` (cached on all platforms).

```ts
import { app } from 'bunmaska'

console.log(app.getBadgeCount())
```

### `app.requestSingleInstanceLock([additionalData])`

* `additionalData` unknown (optional) - JSON-serializable data forwarded to the primary instance.

Returns `boolean` - `true` if this is the primary instance and your app should continue loading; `false` if another instance already holds the lock, in which case this process's `argv`/`cwd`/`additionalData` have been handed to the primary (it receives them as a `second-instance` event) and you should quit. On macOS and Linux the hand-off finishes before the call returns, so quitting at once, even with `process.exit()`, loses nothing (on macOS only while the socket path in `userData` stays under 104 bytes; past that it is in flight, as on Windows); on Windows it is still in flight, and `app.quit()` or `app.exit()` wait for it for up to half a second. The primary is the instance whose lock file is answered by its socket: a lock left by a crashed instance is taken over even when the OS has given its process id to another program. The lock is released when the process exits. It is unverified on Windows.

```ts
import { app, BrowserWindow } from 'bunmaska'

let mainWindow: BrowserWindow | null = null

const gotTheLock = app.requestSingleInstanceLock({ from: 'cli' })

if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', (event, argv, workingDirectory, additionalData) => {
    if (mainWindow) mainWindow.focus()
  })

  app.whenReady().then(() => {
    mainWindow = new BrowserWindow({})
  })
}
```

### `app.hasSingleInstanceLock()`

Returns `boolean` - whether this process currently holds the single-instance lock.

```ts
import { app } from 'bunmaska'

console.log(app.hasSingleInstanceLock())
```

### `app.releaseSingleInstanceLock()`

Releases the single-instance lock held by this process, allowing other instances to run again.

```ts
import { app } from 'bunmaska'

app.releaseSingleInstanceLock()
```

### `app.disableHardwareAcceleration()`

Does nothing: WebKit decides on GPU use itself. Accepted so Electron startup code runs; the first call logs a warning.

### `app.enableSandbox()`

Does nothing: pages never get Node in Bunmaska, which is what Electron's sandbox guarantees. The first call logs a warning.

### `app.setAppUserModelId(id)` _Windows_

* `id` string

Sets the app's AppUserModelID, the identity Windows groups taskbar buttons and notifications under, as Electron does. Windows rejects an id longer than 128 characters or one with spaces; Bunmaska then logs a warning. Does nothing on macOS and Linux.

### `app.setAsDefaultProtocolClient(protocol[, path, args])`

Returns `false` and does nothing; the first call logs a warning. URL schemes are registered when the app is built, as Electron's packagers do, not at runtime: on macOS, declare the scheme in [`mac.protocols`](/docs/building#url-schemes-infoplist-keys-and-entitlements), and a built app then opens those links and emits [`open-url`](#event-open-url-macos).

### `app.removeAsDefaultProtocolClient(protocol[, path, args])` / `app.isDefaultProtocolClient(protocol[, path, args])`

Both return `false`, with one warning each: Bunmaska neither unregisters a scheme at runtime nor reads which app the OS would open it with.

### `app.setLoginItemSettings(settings)`

Does nothing: launch at login is not registered at runtime. The first call logs a warning.

### `app.getLoginItemSettings([options])`

Returns Electron's `LoginItemSettings` for an app that is not a login item: `openAtLogin: false`, `status: 'not-registered'` and the rest `false`, with an empty `launchItems`.

## Events

The `app` object emits the following events.

### Event: 'ready'

Emitted once, when Bunmaska has finished initializing and is ready to create windows. As in Electron it fires after the current tick, so a listener added later in the same tick still hears it, and a bare `app.on('ready', ...)` is enough to start the app. You can also call `isReady()` or use `whenReady()`.

Note: unlike Electron, the listener receives no arguments - no `event` and no `launchInfo`.

```ts
import { app } from 'bunmaska'

app.on('ready', () => {
  // ready to create windows
})
```

### Event: 'before-quit'

Returns:

* `event` Event

Emitted first when a quit begins, before any window closes: from `app.quit()`, the `quit` menu role, closing the last window without a `window-all-closed` listener, and on macOS Cmd+Q, the Dock's Quit and logout. Calling `event.preventDefault()` aborts the quit.

```ts
import { app } from 'bunmaska'

app.on('before-quit', (event) => {
  event.preventDefault()
})
```

### Event: 'will-quit'

Returns:

* `event` Event

Emitted once every window has closed and the app is about to quit. Calling `event.preventDefault()` aborts the quit and the app keeps running, run loop included.

```ts
import { app } from 'bunmaska'

app.on('will-quit', (event) => {
  // last chance to clean up; call event.preventDefault() to stay alive
})
```

### Event: 'quit'

Returns:

* `event` Event
* `exitCode` Integer

Emitted when the application is quitting, just before the native run loop stops and the process exits, after `app.quit()` and after `app.exit()`. A vetoed quit never reaches it.

```ts
import { app } from 'bunmaska'

app.on('quit', (_event, exitCode) => {
  console.log(`quitting with code ${exitCode}`)
})
```

### Event: 'second-instance'

Returns:

* `event` Event
* `argv` string[] - the second instance's command-line arguments.
* `workingDirectory` string - the second instance's working directory.
* `additionalData` unknown - the JSON data the second instance passed to `requestSingleInstanceLock`.

Emitted inside the primary instance when a second instance starts and calls `app.requestSingleInstanceLock()`. As in Electron it never fires before `ready`: a launch that arrives earlier is held until then. Typically used to focus the existing window. See the `requestSingleInstanceLock` example above.

### Event: 'activate' _macOS_

Returns:

* `event` Event
* `hasVisibleWindows` boolean

Emitted when the app is activated again, such as by a click on its Dock icon. The scaffold's handler reopens a window here when none is open, as Electron's starters do.

### Event: 'open-url' _macOS_

Returns:

* `event` Event
* `url` string

Emitted when the user opens a URL with one of the schemes the build declared in [`mac.protocols`](/docs/building#url-schemes-infoplist-keys-and-entitlements).

### Event: 'open-file' _macOS_

Returns:

* `event` Event
* `path` string

Emitted when the user opens a file with the app, for example by dropping it on the Dock icon.

### Event: 'browser-window-created'

Returns:

* `event` Event
* `window` BrowserWindow

Emitted when a `BrowserWindow` is created, `window.open` popups included.

### Event: 'web-contents-created'

Returns:

* `event` Event
* `webContents` WebContents

Emitted when a window's web contents is created, before its first page loads: the usual place to install a [`will-navigate`](/docs/api/web-contents#event-will-navigate) guard on every window.

### Event: 'browser-window-focus' / 'browser-window-blur'

Returns:

* `event` Event
* `window` BrowserWindow

Emitted when a window gains or loses focus.

### Event: 'window-all-closed'

Emitted when all windows have been closed. As in Electron, closing the last window quits the app when nobody listens; once you subscribe, you decide whether it quits. It is not emitted while `app.quit()` is closing the windows.

```ts
import { app } from 'bunmaska'

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
```

## Properties

### `app.isPackaged` _Readonly_

A `boolean` - `true` only inside a compiled `bunmaska build` binary, `false` under `bunmaska dev`, `bunmaska run` or plain `bun`. Useful for distinguishing development from production.

```ts
import { app } from 'bunmaska'

const baseURL = app.isPackaged ? 'app://index.html' : 'http://localhost:5173'
```

### `app.name`

A `string` accessor mirroring `getName()` / `setName()`.

```ts
import { app } from 'bunmaska'

app.name = 'My Great App'
console.log(app.name)
```

### `app.badgeCount` _macOS_

An `Integer` accessor mirroring `getBadgeCount()` / `setBadgeCount()`. Setting it on macOS updates the dock badge (`0` hides it); off macOS the value is still cached.

```ts
import { app } from 'bunmaska'

app.badgeCount = 5
```

### `app.applicationMenu`

A `Menu | null` accessor that gets/sets the application menu bar (delegates to `Menu.getApplicationMenu()` / `Menu.setApplicationMenu()`).

```ts
import { app, Menu } from 'bunmaska'

app.applicationMenu = Menu.buildFromTemplate([
  { label: 'File', submenu: [{ role: 'quit' }] }
])
```

### `app.commandLine` _Readonly_

Electron's `CommandLine`: `appendSwitch(switch[, value])`, `appendArgument(value)`, `hasSwitch(switch)`, `getSwitchValue(switch)` and `removeSwitch(switch)`. It starts with the switches your app was launched with (`--name` or `--name=value`, up to a bare `--`), and reads back the ones you append. They are Chromium switches, so WebKit never sees them: the first `appendSwitch` or `appendArgument` logs a warning saying so.

```ts
import { app } from 'bunmaska'

if (app.commandLine.hasSwitch('verbose')) {
  console.log('launched with --verbose')
}
```

### `app.userAgentFallback`

A `string` - the User-Agent a session uses when it has none of its own. It starts as the engine's own (WebKit's on macOS, Linux and Windows), and a value you set applies to windows created afterwards. A per-session `session.setUserAgent` takes precedence. Set this early in initialization.

```ts
import { app } from 'bunmaska'

app.userAgentFallback = 'MyApp/1.0'
```

### `app.dock` _macOS_ _Readonly_

A `Dock | undefined` property - the macOS dock object, or `undefined` on other platforms. The Bunmaska `Dock` is a small object with:

* `setBadge(text: string): void` - set the dock badge text (`''` clears it).
* `getBadge(): string` - the current dock badge text.
* `bounce(type?: 'critical' | 'informational'): void` - bounce the dock icon; `'critical'` bounces until the app is focused.
* `hide(): void` - hide the dock icon, by switching the app to the `accessory` activation policy (as a menu bar app uses).
* `show(): Promise<void>` - show it again (the `regular` policy).
* `isVisible(): boolean` - whether the activation policy is `regular`.

This is a narrower surface than Electron's `Dock` (no `setMenu`, `setIcon`, `cancelBounce`, `downloadFinished`), and `bounce` returns nothing rather than a request id.

```ts
import { app } from 'bunmaska'

app.dock?.setBadge('!')
app.dock?.bounce('critical')
```

## Not in Bunmaska (yet)

Bunmaska implements the lifecycle, paths, metadata, locale, single-instance, and macOS desktop core of Electron's `app`. The following notable Electron members are **not** implemented:

- **`app.focus()`** - no programmatic app/window focus from the `app` module.
- **`app.getFileIcon()`** - no file-icon lookup.
- **Protocol-client APIs** - `getApplicationNameForProtocol` and `getApplicationInfoForProtocol` are absent; `setAsDefaultProtocolClient` and its two siblings answer `false` (see above).
- **Recent-documents APIs** - `addRecentDocument`, `clearRecentDocuments`, `getRecentDocuments`.
- **GPU / hardware APIs** - `isHardwareAccelerationEnabled`, `disableDomainBlockingFor3DAPIs`, `getGPUFeatureStatus`, `getGPUInfo`, `getAppMetrics`. (Bunmaska runs on system WebKit, not Chromium, so the `chrome://gpu`-shaped surface does not exist.)
- **Networking** - `configureHostResolver`, `setProxy`, `resolveProxy`, `importCertificate`, `setClientCertRequestPasswordHandler`, `configureWebAuthn`.
- **Accessibility APIs** - `isAccessibilitySupportEnabled`, `setAccessibilitySupportEnabled`, `getAccessibilitySupportFeatures`, `setAccessibilitySupportFeatures`, and the `accessibilitySupportEnabled` property.
- **Emoji panel** - `isEmojiPanelSupported` / `showEmojiPanel`.
- **macOS Handoff / user-activity APIs** - `setUserActivity`, `getCurrentActivityType`, `invalidateCurrentActivity`, `resignCurrentActivity`, `updateCurrentActivity`, and the related `continue-activity*` / `activity-was-continued` / `update-activity-state` events.
- **macOS app-relocation / security APIs** - `isInApplicationsFolder`, `moveToApplicationsFolder`, `isSecureKeyboardEntryEnabled`, `setSecureKeyboardEntryEnabled`, `startAccessingSecurityScopedResource`.
- **`getPath` names** - `recent` and `assets` are not supported.
- **Properties** - `runningUnderARM64Translation` and `accessibilitySupportEnabled` are not exposed.
- **Windows taskbar/jump-list APIs** - `setUserTasks`, `getJumpListSettings`, `setJumpList`, `setToastActivatorCLSID`, and the `toastActivatorCLSID` property. (Bunmaska runs on Windows, but these jump-list/taskbar extras are not wired on any platform yet.)
- **Events** - many Electron `app` events are not emitted by this module, including `will-finish-launching`, `certificate-error`, `select-client-certificate`, `login`, `gpu-info-update`, `render-process-gone`, `child-process-gone`, `accessibility-support-changed`, `session-created`, and the macOS `did-become-active` / `did-resign-active` / `new-window-for-tab` events. `activate`, `open-url` and `open-file` (above) come from macOS itself, so they never fire on Linux or Windows.
