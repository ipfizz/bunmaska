---
title: "autoUpdater"
description: "Application self-update for Bunmaska on macOS, Linux, and Windows: check/download/verify over an Ed25519-signed feed, with a real swap-and-relaunch installer."
order: 23
---

Enables Bunmaska apps to update themselves from a channel feed that `bunmaska build --update` produces. It is a drop-in subset of Electron's `autoUpdater`, but built on plain Bun rather than Squirrel: it reads an `update.json` manifest, compares versions, verifies the manifest's **Ed25519 signature**, downloads the artifact, verifies its own signature plus size and content hash, decompresses (zstd, off the main thread) and stages a `.tar`, then swaps the installed bundle and relaunches via a detached helper.

Process: Main. The `autoUpdater` singleton is a Node.js [`EventEmitter`](https://nodejs.org/api/events.html). Two things that differ from Electron up front, so you don't get surprised:

- The feed is Bunmaska's own `update.json`, not Squirrel's, so `update-electron-app`, update.electronjs.org and `electron-updater` feeds don't work. As in Electron, an available update downloads on its own; `downloadUpdate()` is there too, electron-updater style, for apps that set `autoDownload = false`.
- **Updates must be signed.** Nothing is downloaded unless `update.json.sig` and the artifact's `.sig` verify against the `publicKey` you pass to `setFeedURL`. Generate the key pair with [`bunmaska keygen`](/docs/cli), sign releases with `bunmaska build --update --update-key`, and bake the public key into your app. An integrity hash alone is not trust - a compromised feed controls the manifest, so only the signature proves the bytes came from you.

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.setFeedURL({
  url: 'https://updates.example.com/myapp/stable',
  publicKey: UPDATE_PUBLIC_KEY_PEM, // from `bunmaska keygen`
});

autoUpdater.on('update-downloaded', () => autoUpdater.quitAndInstall());
autoUpdater.on('error', (err) => console.error('update failed', err));

await autoUpdater.checkForUpdates();
```

The end-to-end publishing flow (keygen, build flags, hosting the feed) is walked through in [Building & Distribution](/docs/building).

## Methods

### `autoUpdater.setFeedURL(options)`

`setFeedURL(options: { url: string; publicKey?: string; channel?: string } | string): void`

Sets the base URL of the channel feed - the directory where `update.json`, `update.json.sig`, the artifact and its `.sig` live. Accepts either an options object or a bare string. Throws if the URL is missing, empty, or unparseable, or if `publicKey` is not a PEM Ed25519 public key. Each call replaces the whole configuration: an option you leave out is unset, not kept from an earlier call, and an update found or downloaded under a different feed is dropped.

The URL must be **https**; a plaintext feed is refused at set time (`http` is allowed only for `localhost`/`127.0.0.1`/`[::1]`, so you can test against a local server). A query string, such as an access token, is kept on every file the updater fetches.

- `publicKey` - the PEM Ed25519 public key that `update.json.sig` and every downloaded artifact's `.sig` must verify against. This is *your* release key from `bunmaska keygen`, baked into your app - not a Bunmaska key. Without it nothing is downloaded, and `update.json` is not checked either, so `update-available` is only a hint.
- `channel` - a manifest whose `channel` differs is rejected (guards against channel confusion, e.g. a canary build being offered to stable users). Defaults to the channel `bunmaska build` built the app for; pass it to move an app to another channel.

A built app also rejects a manifest whose `name` is not the name it was built with, so one key can sign several apps without one app's feed installing another.

Electron's `headers`, `serverType`, and `allowAnyVersion` options are not implemented; put an access token in the URL's query string instead of a header.

```ts
import { autoUpdater } from 'bunmaska';

// object form - what production apps should use
autoUpdater.setFeedURL({
  url: 'https://updates.example.com/myapp/stable',
  publicKey: UPDATE_PUBLIC_KEY_PEM,
  channel: 'stable',
});

// string form is accepted, but leaves no publicKey - fine for checking (with
// autoDownload = false), useless for downloading
autoUpdater.setFeedURL('https://updates.example.com/myapp/canary');
```

### `autoUpdater.getFeedURL()`

`getFeedURL(): string`

Returns the configured feed URL, or `''` if `setFeedURL` has not been called yet.

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.setFeedURL({ url: 'https://updates.example.com/myapp/stable' });
console.log(autoUpdater.getFeedURL()); // "https://updates.example.com/myapp/stable"
```

### `autoUpdater.checkForUpdates()`

`checkForUpdates(): Promise<UpdateCheckResult | null>`

Fetches `<feedURL>/update.json` and compares its `version` against the running app's version. Emits `checking-for-update`, then either `update-available` or `update-not-available`. With a `publicKey` set, `update.json.sig` is verified first, so nothing is announced that you did not sign.

Resolves to `{ updateInfo, manifest }` when a newer version exists, or `null` when the app is up to date. Rejects (and emits `error`) on a network, signature or manifest-parse failure, when the manifest targets a different OS/architecture than the running build, when its `channel` differs from the app's (see `setFeedURL`), when its `name` is not the name the app was built with, or when its `name` holds a character the install helper cannot use (`"`, `%`, `/`, `\` or a control character). It also rejects before `setFeedURL`, and while the app's own version is unknown (`0.0.0`, see [`app.getVersion`](/docs/api/app#appgetversion)): an app that cannot tell its version would reinstall the same update forever.

As in Electron, a newer version then starts downloading on its own, unless `autoDownload` is `false`.

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.setFeedURL({ url: 'https://updates.example.com/myapp/stable', publicKey: UPDATE_PUBLIC_KEY_PEM });

const result = await autoUpdater.checkForUpdates();
if (result) {
  console.log(`update ${result.updateInfo.version} available`);
} else {
  console.log('already on the latest version');
}
```

### `autoUpdater.downloadUpdate()`

`downloadUpdate(): Promise<StagedUpdate>`

Downloads the artifact for the update found by the most recent `checkForUpdates()` (which calls it for you unless `autoDownload` is `false`) and runs the full verification chain:

1. **Manifest signature** - `checkForUpdates()` already verified `update.json.sig` over the exact `update.json` it acted on, which authenticates the version, OS/arch, channel, name, size and hash.
2. **Install location** - an app the installer could not replace (a mounted disk image, macOS App Translocation, a folder the user cannot write to) rejects here, before any download. This check belongs to the default installer: with your own `install` (below), it runs only if you pass `assertInstallable` too.
3. **Size caps** - the declared compressed size must be within 512 MB *before* any bytes are fetched; the download is streamed and cut off at the signed size, and a redirect off https is refused.
4. **Byte length + wyhash** - the downloaded bytes must match the manifest's `size` and `hash`.
5. **Artifact signature** - `<artifact>.sig` is fetched from the feed and verified against the `publicKey` from `setFeedURL`. No key configured, or a bad signature on either file, and the whole download rejects - **unsigned updates are refused**.

Only then is the artifact decompressed (zstd) and the resulting `.tar` staged in the app's own private temp folder, where each download replaces the previous one. The decompressed tar must stay within 2 GB: a sanity bound, checked after decompressing, behind the signature. Emits `update-downloaded` on success. A call while a download runs shares it, and an update already staged is not downloaded again. Rejects (and emits `error`) if no update is pending - call `checkForUpdates()` first - or if any step above fails. Resolves to a `StagedUpdate` (`{ manifest, tarPath }`).

Electron's core `autoUpdater` has no such method (its download is implicit); it mirrors `electron-updater`.

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.autoDownload = false; // ask first, e.g. on a metered connection

autoUpdater.on('update-available', async () => {
  const staged = await autoUpdater.downloadUpdate();
  console.log(`staged ${staged.manifest.version} at ${staged.tarPath}`);
});
```

### `autoUpdater.quitAndInstall()`

`quitAndInstall(): void`

Installs the staged update and relaunches. Throws if nothing has been downloaded - wait for `update-downloaded`. Only this call installs: Electron also applies a downloaded update at the next start, while Bunmaska downloads it again on the next check.

The default installer is a real swap, not a stub: it writes a small detached helper (a `/bin/sh` script on macOS/Linux, a `cmd` script on Windows, which gets every path from its environment so non-ASCII and `%` in folder names are safe), calls `app.quit()`, and the helper then waits for the process to exit, extracts the staged tar into a **temp sibling** of the install root, rename-swaps it into place (so a half-finished extract can never brick the installed app - the second rename rolls back the first on failure; on Windows each rename retries for a few seconds while antivirus holds a file), relaunches the new build, and deletes itself. If any helper step fails, it relaunches the old app instead and deletes the staged tar, so a failed update never leaves the user with nothing to open.

Before quitting it checks that the folder holding the app can take the swap. If not (the app runs from a mounted disk image, from macOS App Translocation, or from a folder like `C:\Program Files` the user cannot write to), it throws without quitting, rather than quitting into a helper that can only fail.

Because it goes through `app.quit()`, a `before-quit`, window `close` or `will-quit` veto keeps the app running; the helper keeps waiting and installs once the app does exit. Calling `quitAndInstall()` again after a veto only asks to quit again: one process starts one helper.

Two honest caveats:

- It refuses to swap when the running process is not an installed bundle: `bun main.ts` in dev, or a binary outside the layout `bunmaska build` produces (`<Name>.app/Contents/MacOS/<Name>`, an AppDir's `usr/lib/<slug>/<slug>`, or `<Name>/<Name>.exe` on Windows). A `.deb` install counts as outside it: that one belongs to the package manager. It then **throws** without quitting, leaving the staged tar in place.
- The POSIX helper is run for real in the unit tests and the Windows helper in the Windows test suite, but a live update of a real installed app is the one step the test suite does not exercise end to end. If you need a different install strategy, the installer is injectable (see _Replacing the installer_ below).

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.on('update-downloaded', () => {
  // quits the app; a detached helper swaps the bundle and relaunches
  autoUpdater.quitAndInstall();
});
```

## Events

The `autoUpdater` object emits the following events.

### Event: 'checking-for-update'

Emitted when `checkForUpdates()` begins. No arguments.

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.on('checking-for-update', () => console.log('checking…'));
```

### Event: 'update-available'

Returns:

- `updateInfo` UpdateInfo - `{ version, releaseName }`.

Emitted when a newer version is found. As in Electron, the update then downloads on its own, unless `autoDownload` is `false`.

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.on('update-available', (info) => {
  console.log(`v${info.version} (${info.releaseName}) is available`);
});
```

### Event: 'update-not-available'

Returns:

- `updateInfo` UpdateInfo - the manifest's `{ version, releaseName }`, even though it isn't newer.

Emitted when the feed's version is not newer than the running app.

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.on('update-not-available', () => console.log('up to date'));
```

### Event: 'update-downloaded'

Returns, in Electron's order:

- `event` UpdateInfo - `{ version, releaseName }`, in the place of Electron's event object.
- `releaseNotes` string - always `''`: the `update.json` manifest carries no notes.
- `releaseName` string - the app name in the manifest.
- `releaseDate` Date - when the download finished (the manifest carries no date; Electron does the same on Windows).
- `updateURL` string - the artifact's URL.

Emitted after the update has been fetched, verified (size, hash, signature), and staged, each time a download finishes or finds the same update already staged. Call `quitAndInstall()` to apply it.

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.on('update-downloaded', (event, releaseNotes, releaseName) => {
  console.log(`${releaseName} v${event.version} is ready to install`);
});
```

### Event: 'error'

Returns:

- `error` Error

Emitted when a check, download or verification fails. The updater emits `error` only when a listener is attached, so an unhandled `error` event can never throw. The promises from `checkForUpdates()` and `downloadUpdate()` still reject for anyone who awaits them, but they are marked handled, so Electron's fire-and-forget pattern (call without awaiting, listen for `error`) never trips an unhandled-rejection crash.

```ts
import { autoUpdater } from 'bunmaska';

autoUpdater.on('error', (err) => console.error('auto-update error:', err));
```

## Properties

### `autoUpdater.autoDownload`

A `boolean`, `true` by default: an update found by `checkForUpdates()` downloads on its own, as in Electron. Set it to `false` (electron-updater's flag) to call `downloadUpdate()` yourself, for example after asking the user.

## Types

For reference, the small object shapes used above:

```ts
type UpdateInfo = { version: string; releaseName: string };

type StagedUpdate = {
  manifest: UpdateManifest; // parsed update.json
  tarPath: string;          // decompressed .tar in the app's private stage dir
};

type UpdateCheckResult = { updateInfo: UpdateInfo; manifest: UpdateManifest };
```

## Replacing the installer

Every side effect (network fetch, decompress, disk staging, install) is an injectable dependency, which is how the check/download/verify engine stays unit-testable. The most useful seam for apps with special install requirements is `install`: supply your own to replace the default detached swap-and-relaunch.

```ts
import { AutoUpdaterImpl } from 'bunmaska';

const updater = new AutoUpdaterImpl({
  install: (staged) => {
    // staged.tarPath is the verified, decompressed bundle
    myInstaller.applyAndRelaunch(staged.tarPath);
  },
});
```

## Not in Bunmaska (yet)

Compared to Electron's `autoUpdater`, the following are intentionally absent:

- **Squirrel.Windows / MSIX** - Bunmaska runs the same plain tar + zstd pipeline on Windows as elsewhere, so there is no Squirrel.Windows, no MSIX detection, no `allowAnyVersion` downgrade option, and no `--squirrel-firstrun` handling.
- **Squirrel.Mac** - even on macOS there is no Squirrel. Trust comes from the Ed25519 signature on the artifact; code-signing the swapped bundle for Gatekeeper is still on you (sign what you feed to `bunmaska build --update`).
- **Event: `before-quit-for-update`** - not emitted, and `before-quit` fires before the windows close rather than after (Electron reverses that order for `quitAndInstall`). `quitAndInstall()` goes straight through the installer seam (the default calls `app.quit()` after spawning the helper).
- **`setFeedURL` options `headers`, `serverType`, `allowAnyVersion`** - the accepted options are `url`, `publicKey`, and `channel`. For an authenticated feed, put the token in the URL's query string: it is kept on every request.
- **Applying a downloaded update at the next start** - only `quitAndInstall()` installs. A downloaded update that was never installed is fetched again on the next check.
- **Release notes and dates** - `update-downloaded` passes an empty `releaseNotes` and the download time as `releaseDate`, because `update.json` carries neither.
