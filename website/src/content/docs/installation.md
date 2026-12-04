---
title: Installation
description: One package, no postinstall ritual, no compiler. You will need Bun - yes, that is the point.
order: 3
---

## Requirements

- **[Bun](https://bun.sh) ≥ 1.4.5.** Bunmaska runs on Bun, not Node. This is not negotiable; it's the foundation. Bunmaska tracks the latest stable Bun, so this floor moves up with Bun's releases. The `bunmaska` command and your app both refuse an older Bun (`bun upgrade` fixes it); an app started on one throws `ERR_BUN_VERSION`.
- **macOS, Linux, or Windows.** Each drives WebKit, so no Chromium ships with your app.
  - macOS 13 or later uses AppKit + `WKWebView` via `objc_msgSend`.
  - Linux uses GTK 4 + WebKitGTK 6 via `dlopen` (so `libgtk-4` 4.10+ and `libwebkitgtk-6.0` 2.42+ need to be present - they are on most modern desktops).
  - Windows (x64) uses Win32 + a WinCairo `WebKit2.dll` we build from source and bundle (there's no system WebKit on Windows). ARM64 is on the roadmap.

## Install

Published as [bunmaska on npm](https://www.npmjs.com/package/bunmaska); the CLI ships in the same package.

```sh
bun add bunmaska
# or, if you must:
npm i bunmaska
```

That's the whole install. No native build step runs. No `node-gyp`. No Python. If your terminal is suspiciously quiet, that's correct.

## The CLI comes with it

The package carries the `bunmaska` command - scaffold, dev, run, and package. A project install puts it in `node_modules/.bin`, which is not on your `PATH`, so run it through `bunx` or a package script:

```sh
bunx bunmaska init my-app     # scaffold a runnable starter (no install needed first)
bun run dev                   # in the scaffold: run with file-watch + auto-restart
bun run build                 # in the scaffold: a .app or AppDir/.deb in out/
bunx bunmaska --help          # every command
```

Install it globally if you want a bare `bunmaska` command everywhere:

```sh
bun add -g bunmaska
bunmaska --help
```

> Heads up: until 1.0, a minor version can change the API. The scaffold depends on a `^` range of the version that made it, which never crosses into the next minor line, so an update cannot pull a breaking release in. A range without a prerelease tag (`0.2.x`, say) matches no beta, so keep the `-beta` tag in a range you write yourself. We'll tell you what changed in the [changelog](/docs/changelog).

Next: [Quickstart](/docs/quickstart).
