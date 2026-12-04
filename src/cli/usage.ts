import { BUNMASKA_VERSION } from '../common/version';

export const USAGE = `bunmaska ${BUNMASKA_VERSION}

Usage:
  bunmaska init [dir]                    Scaffold a new Bunmaska project (default: .)
  bunmaska init <name> <dir>             ...named <name>, e.g. init my-app .
                [--id <bundle.id>]       ...with this bundle id (default:
                                         com.example.<name>)
  bunmaska dev [entry.ts]                Run the app, restarting on file changes
  bunmaska run <entry|dir> [args...]     Launch a Bunmaska app (bun run <entry>); a
                                         directory runs its package.json "main"
  bunmaska <entry|dir> [args...]         The same as run: bunmaska . as electron .
  bunmaska build [entry.ts] [options]    Bundle a distributable app (entry defaults
                                         to the config's "entry", then package.json
                                         "main")
  bunmaska engine <subcommand>           Manage the store of pinned web engines
  bunmaska keygen [--out <dir>]          Generate the Ed25519 update-signing key
                                         pair: the public .pem here, the private
                                         one in ~/.bunmaska/keys/<project>
                                         (both in <dir> with --out)
  bunmaska doctor [dir]                  Report runtime, store, and the engine pin
  bunmaska --help                        Show this help
  bunmaska --version                     Print the Bunmaska version

engine subcommands:
  list                  Installed engines (side by side) and their refcounts
  available             Engines published on the feed (marks installed + this-machine)
  which [dir]           The engine-id a project resolves (defaults to system)
  install <id|path|url> Install an engine: an engine-id (from the official feed),
                        a local engine directory, or a signed published .tar.zst URL
  use <id> [--for dir]  Print the config that pins an engine per-project (no global switch)
  prune [--dry-run]     Garbage-collect engines no installed app references
                        (use --force to prune when no app has registered yet)
  verify <id>           Structurally verify an installed engine

build options:
  --target <os>      Build target: macos | linux | windows (default: host platform)
  --name <Name>      Display/bundle name (default: derived from <entry>)
  --id <bundle.id>   Bundle identifier (default: com.bunmaska.<name-slug>)
  --out <dir>        Output directory (default: current directory)
  --icon <path>      App icon. macOS accepts a .icns (copied as-is) or a .png
                     (converted to .icns via sips/iconutil); linux takes a .png;
                     windows takes a .ico (embedded into the .exe). A config
                     icon the target cannot use is skipped with a warning.
  --sign <identity>  Code-sign the macOS .app with the hardened runtime: a
                     'Developer ID Application: Name (TEAMID)' identity in your
                     keychain, or '-' (ad hoc). Without it the .app is sealed
                     ad hoc, without the hardened runtime.
  --dmg              Also build a <Name>.dmg disk image of the macOS .app
                     (macOS-only; uses hdiutil), with an /Applications symlink.
  --notarize         Notarize the macOS .app (needs a Developer ID --sign, not
                     '-'): zips it, submits via 'xcrun notarytool --wait',
                     staples the ticket. Signs in with the keychain profile in
                     BUNMASKA_NOTARIZE_PROFILE, or an App Store Connect API key
                     (BUNMASKA_NOTARIZE_KEY, _KEY_ID, _ISSUER), else it is
                     skipped with guidance.
  --update           Also emit the auto-update feed beside the bundle: a
                     <name>-<channel>-<os>-<arch>.tar.zst and an update.json the
                     runtime autoUpdater reads. The arch is the host's (Windows:
                     always x64).
  --update-key <pem> Sign the --update feed: writes a detached .sig beside both
                     the .tar.zst and update.json with this Ed25519 private key
                     (generate one with 'bunmaska keygen'). Without it the feed
                     is unsigned and the runtime autoUpdater will refuse it.
  --channel <name>   Release channel for --update (default: the config's
                     updates.channel, else stable).
  --embed-engine <dir>  Windows only: bundle a WinCairo WebKit engine directory
                     into the app's webkit/ folder so the built .exe runs on any
                     machine (otherwise it needs its pinned engine installed in
                     the user's engine store).

'bunmaska build' produces a macOS .app, a Linux AppDir + .tar.gz + .deb, or a
Windows portable dir + .zip. --target cross-builds (e.g. a macOS host can build
Linux or Windows). --sign and --notarize are macOS-only (codesign/notarytool).`;
