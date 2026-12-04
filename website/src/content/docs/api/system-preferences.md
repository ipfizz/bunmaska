---
title: "systemPreferences"
description: "Read camera, microphone and screen permissions, accessibility trust, user defaults and the accent color from the Bunmaska main process."
order: 26
---

Process: Main

`systemPreferences` answers questions about the user's system settings. Bunmaska has the part of Electron's module that apps call at startup: media permissions, accessibility trust, user defaults and the accent color. As in Electron, a member exists only on the OSes Electron has it on, so `if (systemPreferences.askForMediaAccess)` works as a platform check.

```ts
import { systemPreferences } from 'bunmaska';

if (process.platform === 'darwin') {
  if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
    await systemPreferences.askForMediaAccess('microphone');
  }
  console.log(systemPreferences.getAccentColor()); // e.g. '007AFFFF'
}
```

## Methods

### `systemPreferences.getMediaAccessStatus(mediaType)` _macOS_ _Windows_

* `mediaType` string - `microphone`, `camera` or `screen`. Any other value throws `Invalid media type`, as in Electron.

Returns `string` - `not-determined`, `granted`, `denied`, `restricted` or `unknown`.

On macOS this is AVFoundation's authorization status for the microphone and camera; for `screen` it is `granted` or `denied`, as macOS reports screen recording. On Windows it is always `granted`, Electron's answer on Windows before Windows 10's camera and microphone switches.

### `systemPreferences.askForMediaAccess(mediaType)` _macOS_

* `mediaType` string - `microphone` or `camera`. Any other value rejects with `Invalid media type`.

Returns `Promise<boolean>` - whether access is granted. macOS asks the user once; after that it answers from the setting. The app needs `NSMicrophoneUsageDescription` / `NSCameraUsageDescription` in its `Info.plist`, as in Electron: without them macOS ends the process.

### `systemPreferences.isTrustedAccessibilityClient(prompt)` _macOS_

* `prompt` boolean - whether to ask the user to trust the app in System Settings when it is not trusted yet.

Returns `boolean` - whether the app may control other apps through the accessibility API.

### `systemPreferences.getUserDefault(key, type)` _macOS_

* `key` string - a key in `NSUserDefaults`, for example `AppleInterfaceStyle` or `AppleActionOnDoubleClick`.
* `type` string - `string`, `boolean`, `integer`, `float`, `double`, `url`, `array` or `dictionary`.

Returns the value. A missing key reads as `''`, `false`, `0`, `[]` or `{}`, as in Electron, and an unknown `type` as `undefined`. An `array` or `dictionary` holding dates or binary data reads as empty.

### `systemPreferences.getAccentColor()`

Returns `string` - the system accent color as `RRGGBBAA` in uppercase hex, as Electron returns it. Implemented on macOS; on Linux and Windows it throws a `BunmaskaError` with code `ERR_NOT_SUPPORTED` for now.

## Events

`systemPreferences` is an `EventEmitter`, but it emits nothing yet. Electron's `accent-color-changed` (Windows, Linux) and `color-changed` (Windows) are not wired.

## Not in Bunmaska (yet)

- `getColor`, `getSystemColor`, `getEffectiveAppearance` and the `effectiveAppearance` property. Use [`nativeTheme`](/docs/api/native-theme) for light and dark.
- `setUserDefault`, `removeUserDefault` and `registerDefaults`.
- The notification members (`postNotification`, `subscribeNotification` and the local and workspace variants).
- `canPromptTouchID` and `promptTouchID`, `getAnimationSettings` and `isSwipeTrackingFromScrollEventsEnabled`.
