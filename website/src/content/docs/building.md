---
title: Building & Distribution
description: Turn your app into real, shippable distributables for every platform Bunmaska supports - .dmg on macOS, AppDir and .deb on Linux, x64 and ARM.
order: 5
---

`bunmaska build` compiles your app with `bun build --compile`, bundles it next to the Bun runtime, and emits native distributables. There's **no Chromium to ship**, so the outputs are small and the build is fast - no Xcode project, no `electron-builder`.

## Build your app

From your project root:

```sh
bunmaska build
```

The entry comes from your `bunmaska.config.ts` (pass it explicitly - `bunmaska build src/main.ts` - if you prefer). By default this targets **the operating system you run it on**; `--target macos|linux|windows` cross-builds from another host (a macOS `.app` needs a macOS host, because every macOS build is code-signed, and a Linux package a macOS or Linux one: Windows has no executable bit to archive). A build is "your compiled code + the Bun runtime" - on macOS and Linux there is no engine to ship at all. Each target builds into its own `<os>-<arch>/` folder under `--out` (default: the current directory), such as `macos-arm64/` or `linux-x64/`, so one `--out` holds every target without their files mixing. Each build replaces its earlier output, so a file you deleted stops shipping, and it refuses to replace a folder it did not write. A name with no Latin letter or digit, like `Заметки`, needs an `id` (`--id` or the config): the `.deb` package and the default bundle id are named after the id's last part, since every such name would otherwise become `app`.

### What ships with the executable

`bunmaska build` copies what your app reads at runtime from your entry file's folder (recursively) into the app: in a `.app` that is `Contents/Resources`, elsewhere the executable's folder. Only these types ship: `.html`/`.htm`, `.js`/`.mjs`/`.cjs`, `.css`, `.json`, `.wasm`, `.txt`, images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.webp`, `.avif`, `.ico`, `.icns`, `.bmp`), fonts (`.woff`, `.woff2`, `.ttf`, `.otf`), media (`.mp3`, `.mp4`, `.m4a`, `.aac`, `.wav`, `.ogg`, `.webm`, `.flac`) and the target's own native libraries (`.dylib` on macOS, `.so` on Linux, `.dll` on Windows). Never: dotfiles, dot directories, `node_modules`, `.app` bundles, any target's build output, or the entry file itself, which is compiled into the executable. It is an allowlist on purpose: the update-signing key or a `.env` that happens to live next to your entry stays home. A `.json` or `.txt` file named like a credential (`credentials.json`, `token.json`, `client_secret_*.json`, a service-account key, or a name with `secret`, `password`, `api-key` or `private-key` in it) is held back with a warning. The build prints every file it ships with its size, and the files it left out.

Anything else goes through globs relative to your project root:

```ts
export default defineConfig({
  assets: {
    include: ['src/data/*.sqlite', 'src/bin/ffmpeg'], // ships whatever its type or name
    exclude: ['src/fixtures/**'],                     // never ships
  },
});
```

Every script beside or below your entry whose path contains `preload` - `preload.js`, `preload.ts`, `src/preload/index.ts`, `settings-preload.mjs`, but never a test, a `.d.ts` or anything in `node_modules` - is bundled on the way, to the same relative path, so `require('electron')` and its own imports are already resolved when it ships, and `process.env.NODE_ENV` reads `production`, as in the renderer build (`development` under `bunmaska dev`). A `.ts` preload ships too, bundled under its own name, so `join(dir, 'preload.ts')` keeps working. Name any other preload in your config: `preload: ['src/bridge.js']`. A packaged app can still bundle a preload at runtime, but there `electron` cannot resolve (Bunmaska's renderer sources are not inside the executable), so a preload the build missed is logged on stderr with an error naming those two fixes, and its window opens without it.

Every build also writes a small `package.json` there with your project's name and version, which is where [`app.getName()`](/docs/api/app) and `app.getVersion()` look in a packaged app.

### Paths in a packaged app

Electron's path idioms work unchanged after `bunmaska build`, however the app is launched:

- [`app.getAppPath()`](/docs/api/app#appgetapppath) is the folder your entry's files ship to (`Contents/Resources` inside a `.app`, where macOS wants an app's data; elsewhere the executable's folder), and relative `loadFile` and preload paths resolve against it, so `win.loadFile('index.html')` finds the shipped page. In dev it is your `package.json` folder, so a relative path means the same in both only when the entry sits there too, as in Electron's quick start; otherwise build paths from `__dirname` or `import.meta.dir`.
- A compiled binary sees `__dirname` as your entry's folder on the build machine and `import.meta.dir` as Bun's embedded `/$bunfs/root`. `loadFile` and `webPreferences.preload` map paths built from either, like `path.join(__dirname, 'preload.js')`, onto the shipped copy. Your own `fs` calls get the raw path, so resolve the files you read yourself against `app.getAppPath()`.
- `process.resourcesPath` is the same folder, so `app.isPackaged ? process.resourcesPath : __dirname` finds a file that sits beside your entry.
- Inside a `.app`, each `.dylib` moves to `Contents/Frameworks`, the one folder where codesign signs libraries, and a link keeps its old path working: `dlopen(join(app.getAppPath(), 'native', 'libfoo.dylib'))` loads it. Give your libraries distinct file names: `Frameworks` is flat, and a build with two `libfoo.dylib` stops and names both.
- A page loaded with `loadFile` gets Electron's `file://` rules: it may load other `file://` URLs, so module scripts, `fetch('./data.json')` and canvas reads of local images work, while requests to `http(s)` origins still follow CORS. See [`loadFile`](/docs/api/web-contents#contentsloadfilefilepath-options).
- Only what sits beside or below your entry ships. A path that climbs out of its folder, like `path.join(__dirname, '../renderer/index.html')`, works in dev and is missing once packaged: keep the entry at the top of what you ship, or let the [`renderer` block](#bundling-your-renderer) build and ship the page.

## macOS

```sh
bunmaska build                 # > macos-arm64/MyApp.app
bunmaska build --dmg           # > macos-arm64/MyApp.app + MyApp.dmg
```

You get:

- **`.app` bundle** - named from `--name`, else `name` in `bunmaska.config.ts`, else the entry file's stem - with a `.icns` icon converted from your PNG. Its `Info.plist` carries your `package.json` version and requires **macOS 13 or later**, the oldest macOS a Bun-compiled binary loads on.
- **A code signature, always.** Without `--sign` the build seals the bundle ad hoc (no certificate), so a downloaded copy reaches Gatekeeper's unidentified-developer prompt instead of being called damaged. `--sign -` signs ad hoc with the hardened runtime, as a Developer ID build is signed; an ad-hoc app has no Team ID, so the hardened runtime's library validation then refuses your own `.dylib` files, which load in a Developer ID build.
- **`.dmg`** - the drag-to-Applications disk image. With `--notarize` it is built after notarization, so it wraps the stapled app.
- **Launch it the way users will:** `open macos-arm64/MyApp.app`, or a double-click in Finder. Started as a raw binary from a terminal (`MyApp.app/Contents/MacOS/MyApp`), the app can paint a white window until you click it to bring it to the front; a launch through Finder or `open` brings it up drawn.
- **Code signing & notarization** (optional but recommended for distribution):

```sh
# Once: keep your notary sign-in in the keychain (it asks for an app-specific password)
xcrun notarytool store-credentials bunmaska-notary --apple-id you@example.com --team-id XXXXXXXXXX

# Sign with your Developer ID, then notarize with Apple
BUNMASKA_NOTARIZE_PROFILE=bunmaska-notary \
bunmaska build --sign "Developer ID Application: Your Name (TEAMID)" --notarize
```

`--notarize` requires `--sign` with a Developer ID identity; the build refuses a missing or ad-hoc (`-`) signature up front, since Apple rejects both, rather than letting you find out after a full compile. Signing with a real identity requests a secure timestamp, which notarization demands. `--notarize` zips the signed `.app`, submits it via `xcrun notarytool --wait`, and staples the ticket. On CI, sign in with an App Store Connect API key instead: `BUNMASKA_NOTARIZE_KEY` (the `.p8` file), `BUNMASKA_NOTARIZE_KEY_ID` and, for a team key, `BUNMASKA_NOTARIZE_ISSUER`. There is no password route: notarytool takes a password only on its command line, where any process on the machine can read it for the whole wait. Without a profile or a key, notarization is skipped with a message saying what to set, rather than failing the build. A signed + notarized app passes macOS Gatekeeper without a warning. (Requires an Apple Developer account - $99/yr, one account, unlimited apps.)

### URL schemes, Info.plist keys and entitlements

A `mac` block in `bunmaska.config.ts` adds what a feature needs to the bundle:

```ts
export default defineConfig({
  mac: {
    protocols: ['myapp'],          // myapp://... links open the app and emit open-url
    extendInfo: {
      NSCameraUsageDescription: 'Video calls use your camera.',
      NSMicrophoneUsageDescription: 'Video calls use your microphone.',
    },
    entitlements: ['com.apple.security.device.camera', 'com.apple.security.device.audio-input'],
  },
});
```

- **`protocols`** declares URL schemes in `Info.plist`, the only way macOS learns which app opens them, so [`open-url`](/docs/api/app) fires for those links.
- **`extendInfo`** adds `Info.plist` keys: strings, numbers, booleans, arrays and objects. A key the build writes from your name, id, version or icon is refused.
- **`entitlements`** adds to the one a signed app gets, `com.apple.security.cs.allow-jit`, which Bun's JIT and `bun:ffi` need under the hardened runtime; the system WebKit needs nothing more. The hardened runtime denies the camera and microphone without the two above. Library validation stays on unless you add `com.apple.security.cs.disable-library-validation`: needed only to load a library another team signed, such as one from Homebrew, and a hole for any library your app can be tricked into loading.

### Architectures

Build on the architecture you're targeting: an **Apple Silicon** Mac produces `arm64`, an **Intel** Mac produces `x64`. To target the other arch, build on a machine (or CI runner) of that arch.

## Linux

```sh
bunmaska build                 # > linux-<arch>/<Name>-linux-<arch>.tar.gz + <slug>_<version>_<arch>.deb
```

You get:

- **`<Name>-linux-<arch>.tar.gz`** - a relocatable AppDir bundle. The binary and its assets live together in `usr/lib/<slug>/`, and `usr/bin/<slug>` is a relative link to the binary, so a `.deb` install puts only that one link in the shared `/usr/bin`.
- **`<slug>_<app-version>_<arch>.deb`** - the app version comes from your project's `package.json` (`0.0.0` if absent), with a prerelease dash turned into `~` so `1.0.0-beta.1` sorts below `1.0.0` the way Debian expects, and its description (also the launcher's tooltip) is the first line of your `package.json` `description`, else the app name; for Debian/Ubuntu and derivatives (the `ar` archive is assembled in pure JS - no `dpkg` toolchain required to produce it).

> The generated `.deb` depends on `libwebkitgtk-6.0-4 (>= 2.42)` and `libgtk-4-1 (>= 4.10)` (and recommends `libnotify4` for notifications), so a user's `apt install` pulls the engine in automatically - you don't ship it, and they don't hunt for it. Those are the [GTK and WebKitGTK floors](/docs/platforms#linux) the runtime needs, so a distro too old to run your app refuses the package instead of letting it crash at launch. Bunmaska never bundles a browser.

### Architectures

The build targets the host architecture: an `x64` box produces `x64`, an **ARM64** box (including a **Raspberry Pi**) produces `arm64`. The same command, no cross-compile gymnastics.

## Windows

`bunmaska build --target windows` compiles a self-contained `.exe` into a portable `windows-x64/<Name>/` directory and zips it. Because Windows ships no system WebKit, the app needs a **WinCairo `WebKit2.dll`**, and without one it refuses to start. To ship one, embed it: `--embed-engine <dir>`, or `engine.embed: true` with an installed engine pin (`bunmaska engine install <id>` first). A build that would ship no engine stops before compiling. One that bakes a pin without embedding it warns: that app runs only where its pinned engine is installed in the store. Only a Windows host can stamp the `.exe` icon and version info (the app name as its description, your `package.json` author as its company); a cross-build from macOS or Linux leaves them out and says so. The stable-train build and ARM64 are next. See [Platform Support](/docs/platforms) and the [roadmap](/roadmap).

## The engine pin

`engine.webkit` in `bunmaska.config.ts` is baked into Linux and Windows bundles, so the app resolves that engine at launch. On macOS a WebKit pin is **not** baked - macOS always runs the system WKWebView today; pinning there is on the [roadmap](/roadmap) - and a [Blink](/docs/concepts/engine#the-blink-engine-experimental) pin stops the build, since that engine runs under `dev` and `run` only. A bare upstream version like `2.52.4` is not resolved yet: `build` bakes `system` and warns (so do `dev` and `run`), so pin a full engine id (see [Pinned WebKit Engine](/docs/concepts/engine)). A malformed pin or an unknown config key fails the config load outright.

## Bundling your renderer

If your renderer is more than a static `index.html` - React, TypeScript, anything that needs a bundler - Bunmaska can own that build. Declare it in `bunmaska.config.ts`:

```ts
import { defineConfig } from 'bunmaska/config';

export default defineConfig({
  name: 'MyApp',
  entry: 'src/main.ts',
  renderer: {
    entry: 'src/renderer/main.tsx',          // your renderer entry
    outDir: 'dist/renderer',                 // default: dist/renderer
    copy: ['src/renderer/index.html'],       // static files copied in verbatim
  },
});
```

With that block in place:

- **`bunmaska dev`** builds the renderer up front, then **rebuilds and live-reloads** the open windows when you edit anything the renderer entry imports (inside its folder or not), any file in that folder, or a `renderer.copy` source - a React component edit no longer restarts the whole app. A broken edit prints the bundler error and keeps the dev loop alive.
- **`bunmaska build`** builds the renderer first and ships the output as a `renderer/` directory with the app's other files, on all three platforms. In dev the output stays in `outDir` (`dist/renderer` by default) under the project, so point `loadFile` at whichever applies:

```ts
import { join } from 'node:path';
import { app } from 'bunmaska';

win.loadFile(join(app.isPackaged ? 'renderer' : 'dist/renderer', 'index.html'));
```

### Why the output looks the way it does

Two deliberate choices. If you bring your own bundler instead, only the second needs copying:

- **A classic IIFE bundle.** One script your `index.html` includes with a plain `<script src>`. ES modules work as well: a `loadFile` page may load other `file://` URLs, Electron's default, so a Vite build's `<script type="module">` runs unchanged.
- **`NODE_ENV` follows the command.** `bunmaska dev` defines `process.env.NODE_ENV` as `development` (the React development runtime, warnings and `jsxDEV`); `bunmaska build` defines `production`. Bun picks the matching JSX runtime from that define, so a `react-jsx` tsconfig needs nothing else.

The `renderer` block is optional: apps with their own bundler setup (Vite, etc.) just keep running it themselves and let `bunmaska dev` live-reload on the output writes - `dist/` is watched.

## Auto-updates

`bunmaska build` can emit a signed update feed, and the runtime `autoUpdater` consumes it. The whole pipeline is four steps.

**1. Generate a signing key pair (once):**

```sh
bunmaska keygen
```

This writes `update-public-key.pem` into your project (bake it into your app) and `update-signing-key.pem` into `~/.bunmaska/keys/<project>/`, printing both paths. The private key signs releases: it never ships in the app and never goes into git, since anyone who holds it can sign updates your users will install. Back it up somewhere safe, and in CI pass it in as a secret file. The `init` scaffold's `.gitignore` lists it too, in case you write it with `--out`.

**2. Build with `--update` and sign the artifact:**

```sh
bunmaska build --update --update-key ~/.bunmaska/keys/my-app/update-signing-key.pem --channel stable
```

This writes a content-hashed `<name>-<channel>-<os>-<arch>.tar.zst`, an `update.json` manifest (its version is read from your project's `package.json`), and a detached Ed25519 signature for each: `update.json.sig` and `<artifact>.sig`. `--channel` defaults to `updates.channel` in your config, else `stable`, and the build records that channel and the app's name in the app itself: a feed must serve an update with the same name and channel, or the app refuses it. These fail before anything is built: `--update-key` or `--channel` without `--update`, a key file that is not an Ed25519 private key, and an app name the installer cannot use as a folder name (`/`, `\`, `"`, `%` or a control character). Each target's feed lands in its own `<os>-<arch>/` folder, next to its build: upload that folder's four feed files. Skipping `--update-key` prints a loud warning and produces an unsigned feed **the runtime autoUpdater will refuse** - fine for a smoke test, useless for shipping. On macOS and Linux there's no browser engine inside, so an update payload is your code plus the Bun runtime (about 40 MB compressed); a Windows update carries the whole app folder, including the embedded engine.

**3. Host the four files** (`update.json`, `update.json.sig`, the `.tar.zst` and its `.sig`) in one https directory per OS and architecture - any static host or object store works. A token in the feed URL's query string is kept on every request, for a feed that needs one.

**4. Wire it up in your app**, with the public key baked in:

```ts
import { autoUpdater } from "bunmaska";

autoUpdater.setFeedURL({
  url: "https://downloads.example.com/myapp/stable",
  publicKey: UPDATE_PUBLIC_KEY_PEM, // contents of update-public-key.pem
});
autoUpdater.on("update-downloaded", () => autoUpdater.quitAndInstall());
autoUpdater.checkForUpdates();
```

As in Electron, an available update downloads on its own. `update.json`'s signature is checked before `update-available` fires, and the artifact's size, content hash and signature before it is staged; `quitAndInstall` performs a real swap - a detached helper waits for the app to exit, extracts into a temp sibling, rename-swaps the bundle into place, and relaunches. See the [autoUpdater reference](/docs/api/auto-updater) for the full contract and its honest caveats (it refuses to swap a non-installed layout or a folder the user cannot write to, and the live swap is the one step CI doesn't exercise end to end).

## A note on signing & trust

For a distribution users will trust on first launch:

- **macOS:** Developer ID signing + notarization (above).
- **Linux:** ship the `.deb` from a repo or a signed release; users get the engine from their package manager.

A built app takes nothing from the folder it starts in: the build turns off Bun's `.env` and `bunfig.toml` autoload, and a packaged app ignores the `BUNMASKA_*` engine variables. Two Bun switches stay open. With `BUN_BE_BUN=1` a Bun-compiled executable runs as the `bun` CLI, and `BUN_OPTIONS` adds runtime flags such as `--preload <script>`. Bun 1.4.5 has no build flag to turn either off (Electron closes the same hole, `ELECTRON_RUN_AS_NODE`, with a fuse), so a process that can set your app's environment can run its own code as your app, with its keychain items and privacy permissions. Signing does not change that.
