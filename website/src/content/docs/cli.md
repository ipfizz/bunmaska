---
title: The CLI
description: "Scaffold, run, and package a Bun desktop app with one CLI: bunmaska init / dev / build, plus the engine-store commands to pin a WebKit version."
seoTitle: "The bunmaska CLI - init, dev, build, engine store"
order: 2
---

The package carries the `bunmaska` command - your **developer tool**. In a project it lives in `node_modules/.bin`, so run it as `bunx bunmaska <command>` or from a package script (the scaffold's `bun run dev` and `bun run build`); `bun add -g bunmaska` puts a bare `bunmaska` on your `PATH`. The whole development loop lives here: scaffold, run, package. It is not bundled into your app and your users never install it; what they get is a standalone executable (see [Shipping Your App](/docs/shipping)). Everything below is for you, not them. `bunmaska <command> --help` prints the usage for any of them. A command rejects flags and extra arguments it does not take, and a failure prints one line, not a stack trace.

## `bunmaska init [dir]`

Scaffolds a runnable starter from an embedded template: `src/main.ts`, `src/preload.js`, a renderer page (`src/index.html`), a `bunmaska.config.ts`, a `package.json` wired to depend on `bunmaska` (with `@types/bun` and a `build` script that writes into `out/`), a `tsconfig.json` so it type-checks out of the box, plus a `.gitignore` and a `README.md`. The app is named after the directory unless you name it yourself, and its package name and bundle id (`com.example.<name>`) follow from that name; `--id <bundle.id>` sets the bundle id. A name with no Latin letter or digit, such as `日記`, takes them from the folder name instead, or asks for `--id` when that has none either. Like an Electron starter, it quits when its last window closes, except on macOS, where clicking the Dock icon reopens a window.

```sh
bunmaska init my-app        # creates ./my-app, named my-app
bunmaska init .             # scaffolds into the current directory, named after it
bunmaska init my-app .      # scaffolds into the current directory, named my-app
bunmaska init 日記 diary --id com.example.diary
```

It refuses to overwrite: if any file it would write already exists, nothing is written.

## `bunmaska dev`

Runs your app and reacts to file changes (debounced, but never held back more than a second, however steadily files change). This is what you'll have open all day, so it is built to not waste your time:

- **Main-process edits restart** the app: your entry and every local module it imports, followed transitively (`.js` included, and so are tsconfig `paths` aliases and `#` imports). A module loaded only through an `import()` of a computed path is not followed: save the entry to restart. The restart waits for the old process to actually exit first (force-killing one that ignores `SIGTERM` after a grace period), so you never get two windows or a lost single-instance lock.
- **Preload edits restart** - every preload your windows bundled, whatever its name, any script whose path contains `preload`, the config's `preload` list, and the files they import (a window bundles its preload once, at construction, so a reload would re-inject the stale script - restarting is the honest action).
- **Web files live-reload** the open windows in place - HTML, CSS, JavaScript, JSON, images, fonts, media - no restart. With a [`renderer` block](/docs/building#bundling-your-renderer) in your config, edits to anything the renderer entry imports (inside its directory or not) and to its `renderer.copy` sources **rebuild the bundle first**, then the new output triggers the reload; a broken edit prints the bundler error and keeps the loop alive. Every restart rebuilds the renderer first, too, so a renderer edit that lands together with a main-process edit is never lost.
- **Everything else is ignored:** TypeScript that neither the entry nor the renderer imports (a Vite renderer keeps its own hot reload), databases, logs and other binaries, so the files your app writes never restart or reload it.
- **Config edits are not applied live.** Editing `bunmaska.config.ts` prints a reminder to restart `bunmaska dev`.
- **Some paths are never watched:** `node_modules`, dotfiles and dot directories, `.app` bundles, the `<os>-<arch>` folders `bunmaska build` writes, and the root-level `build/`, `out/` and `coverage/` directories (the scaffold's `bun run build` writes into `out/`), except the renderer paths your config names, wherever they are. `dist/` is watched on purpose, since your renderer output lands there. A configured path outside the project cannot be watched, and `dev` says so when it starts.
- **No-op saves do nothing.** Changes are content-hashed, so a formatter rewriting identical bytes or a metadata-only touch doesn't restart anything. Atomic editor saves (write-temp-then-rename) are handled too.
- **Window placement survives restarts.** The first window's bounds are saved to `.bunmaska-dev-state.json` (add it to `.gitignore`; the scaffold already does) and restored on the next start, instead of reopening at the OS default - size and position on macOS and Windows, size only on Linux, where the compositor owns position. When your code asks for a different size, or the window is not resizable, the code's size wins and only the position carries over. Packaged apps never touch this.
- If the app has quit and you touch a renderer file, it says so ("app is not running") instead of pretending to reload a corpse.
- **A broken watcher is never silent.** If file watching fails (on Linux, for one, when the inotify watch limit runs out), `dev` watches again once; if that fails too, it stops the app and exits with the reason, rather than leave you editing an app that no longer reloads.
- A project's [engine pin](/docs/concepts/engine) (`engine.webkit` in the config) is respected - `dev` and `run` launch on the pinned engine, same as `build`.

```sh
bunmaska dev
```

## `bunmaska run <entry> [args...]`

Runs an entry file once, no watching. Equivalent to `bun run <entry>` with Bunmaska's runtime wiring; trailing arguments are forwarded to the app (`--help` included), and so are Ctrl+C and `SIGTERM`, so the app gets its chance to quit cleanly. A directory runs its `package.json` `main` (else its `index.js`), and a path where the command would go means `run`, so an Electron start script's `electron .` becomes `bunmaska .`.

```sh
bunmaska run src/main.ts --verbose
bunmaska .
```

Before launching, `dev` and `run` refuse an entry that does not exist, saying where it came from. On Windows, which has no system WebKit, they also refuse to start an app with no engine to load, and print the `bunmaska engine` commands that install and pin one.

## `bunmaska build`

Compiles your app with `bun build --compile`, bundles it next to the Bun runtime (which `dlopen`s system WebKit, so there's no Chromium to ship), and emits real distributables:

- **macOS** - a `.app` bundle (with a `.icns` converted from your PNG), optional code-signing/notarization, and a `.dmg`.
- **Linux** - an AppDir `.tar.gz` and a `.deb`.
- **Windows** (`--target windows`) - a portable `<Name>/` directory and a `.zip` (x64); `--embed-engine <dir>`, or `engine.embed: true` with an installed pin, bundles a WinCairo engine into it.

`--embed-engine`, `--sign`, `--notarize` and `--dmg` are rejected for targets they do not apply to, and `--notarize` without a Developer ID `--sign` (none at all, or ad-hoc `-`) is refused before anything is built.

```sh
bunmaska build
```

The entry defaults to the `entry` in your `bunmaska.config.ts` (the `init` scaffold sets it), then to `package.json`'s `main`; pass it explicitly (`bunmaska build src/main.ts`) to override. `bunmaska dev` resolves its entry the same way, falling back to `src/main.ts`. `name`, `id` and `icon` are read from the same config when the flags are not given - flag beats config, config beats the fallback derived from the entry file name. One config serves every target, so a config `icon` the target cannot use (a `.icns` on a Linux build, say) is skipped with a warning; an explicit `--icon` of the wrong type is still an error.

## `bunmaska build --update`

Everything `build` does, plus it emits the auto-update feed the runtime `autoUpdater` consumes: an `update.json` manifest, a content-hashed `.tar.zst`, and - with `--update-key` - a detached Ed25519 signature for each (`update.json.sig` and `<artifact>.sig`), four files in all. `--channel` defaults to the config's `updates.channel`, else `stable`. On macOS and Linux there's no browser engine to re-download, so an update is your code plus the Bun runtime (about 40 MB compressed); a Windows update carries the whole app folder, including an embedded engine. Each target builds into its own `<os>-<arch>/` folder under `--out`, so each feed keeps its own `update.json`.

```sh
bunmaska build --update --update-key ~/.bunmaska/keys/my-app/update-signing-key.pem --channel stable
```

Without `--update-key` the build prints a loud warning and the feed is **unsigned - the runtime autoUpdater refuses unsigned updates**, so sign anything you intend to ship. The full flow (keygen, hosting, wiring `setFeedURL`) is in [Building & Distribution](/docs/building#auto-updates).

## `bunmaska keygen`

Generates the Ed25519 update-signing key pair: `update-public-key.pem` in the current folder (baked into your app via `autoUpdater.setFeedURL({ url, publicKey })`) and `update-signing-key.pem` in `~/.bunmaska/keys/<project>/` (private - passes to `build --update-key`, never ships in your app, never goes into git: whoever holds it can sign updates your users install). It prints both paths. Refuses to overwrite existing key files; `--out <dir>` writes both into `<dir>`. The `init` scaffold's `.gitignore` lists `update-signing-key.pem` too.

```sh
bunmaska keygen
```

## `bunmaska engine <subcommand>`

Manages the pinned-WebKit engine store - the opt-in "tested == shipped" tier. See [Pinned WebKit Engine](/docs/concepts/engine) for the full story; the subcommands:

```sh
bunmaska engine list             # installed engines (side by side) + refcounts
bunmaska engine available        # engines published on the feed (marks installed + this-machine)
bunmaska engine which [dir]      # the engine a project resolves
bunmaska engine install <id>     # an engine-id, fetched from the feed
bunmaska engine install <path>   # install a local engine directory
bunmaska engine install <url>    # install a published .tar.zst - signature + hash verified
bunmaska engine use <id>         # print the per-project config to add (there is no --global)
bunmaska engine use <id> --for <dir>   # same, for a project in another directory
bunmaska engine prune            # garbage-collect engines no installed app references
bunmaska engine prune --dry-run  # preview what prune would remove
bunmaska engine prune --force    # prune even when no app has registered a dependency yet
bunmaska engine verify <id>      # structural integrity check on an installed engine
```

Most apps never touch this - the system WebKit default is the right answer for them. It's here for when you genuinely need the exact build you tested.

## `bunmaska doctor [dir]`

A quick health report: the Bun version, the platform, the engine store, and the engine the current project resolves (and whether it's installed). It exits 1 when the project pins a full engine id for this OS and architecture that is not installed (a pin built for another platform is reported as such and ignored here), and tells you to run `bun install` in the project when it has no `node_modules`. Run it when something engine-related looks off.

```sh
bunmaska doctor
```
