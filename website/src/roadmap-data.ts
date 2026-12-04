// Every milestone on /roadmap renders from this file.

export type MilestoneStatus = 'shipped' | 'now' | 'beta' | 'later';

export interface Milestone {
  readonly version: string;
  readonly status: MilestoneStatus;
  readonly title: string;
  readonly note: string;
  readonly items: readonly string[];
  readonly exit?: string;
}

export const STATUS_LABEL: Record<MilestoneStatus, string> = {
  shipped: 'Shipped',
  now: 'In progress',
  beta: 'The bar',
  later: 'After beta',
};

export const milestones: readonly Milestone[] = [
  {
    version: 'alpha.5',
    status: 'shipped',
    title: 'The first npm release',
    note: 'three platforms, honest gaps, on npm.',
    items: [
      'The Electron-shaped API on Bun and WebKit: 21 main-process modules, roughly 70-80% of what a typical app touches, pure `bun:ffi`, zero compiled native code, zero runtime dependencies.',
      'macOS and Linux in full. Windows (x64) in beta on a from-source WinCairo WebKit backend, green on CI next to the other two.',
      'The CLI loop, `init` / `dev` / `build`, producing real .app, .deb and .exe distributables, and the pinned-WebKit engine store: side-by-side, id-addressed, signature-verified.',
      'Frameless windows, bundled preloads, and an event-driven macOS run loop that idles at about a tenth of the CPU.',
    ],
  },
  {
    version: 'alpha.6',
    status: 'shipped',
    title: 'Foundation. Unglamorous on purpose.',
    note: 'the fixes and plumbing everything after it stands on.',
    items: [
      'Crash-class fixes from our own code review: a Linux multi-window SIGSEGV and a macOS window use-after-free. Plus a security fix: a signed engine can no longer install under a different pinned id.',
      'The engine feed went live at engines.bunmaska.org, Windows first, because Windows is the one platform that needs a hosted engine. `bunmaska engine install <id>` verifies the Ed25519 signature and the content hash before it extracts anything.',
      'Trusted input on Windows (`webContents.sendInputEvent`), `loadFile` with `{ hash, query, search }`, one shared WebKit context on Windows so a login carries across windows, and smaller Windows binaries.',
      'A test-budget gate in CI: a suite that silently stops registering now fails the build instead of shrinking quietly.',
    ],
  },
  {
    version: 'alpha.7',
    status: 'shipped',
    title: 'The dev loop, rebuilt. Updates you can ship.',
    note: 'the release before this one.',
    items: [
      'Bunmaska owns the renderer build. A `renderer` block in the config makes `dev` rebuild and live-reload a React edit instead of restarting the app, and `build` ships the bundle beside the executable on all three OSes.',
      'A dev loop that respects your saves: changes are content-hashed, atomic editor saves are never lost, a restart waits for the old process to exit, preload edits restart, the engine pin is honored, and the window comes back where you left it.',
      'Signed auto-updates end to end: `bunmaska keygen`, a detached Ed25519 `.sig` from `build --update`, https-only feeds, unsigned updates refused, a real swap-and-relaunch `quitAndInstall`, and a `--notarize` that submits and staples.',
      'API depth: `session.cookies` on macOS and Linux, `capturePage` on Linux, real macOS window geometry with a `move` event, `setApplicationMenu(null)`, Super as Cmd in accelerators, and named `bunmaska/electron` exports.',
      'What did not ship: the stable-train hosted engine. The feed has been live since alpha.6 with one engine on it; the catalogue is alpha.9 work.',
    ],
  },
  {
    version: 'alpha.8',
    status: 'shipped',
    title: 'Docs versus reality. Reality lost three rounds.',
    note: 'the release before this one.',
    items: [
      'Every claim in the docs was checked against the code, per platform, and whichever side was wrong got fixed. A new errors page, a reconciled parity table, and a CLI reference that matches `--help`.',
      'Three real bugs the pass flushed out: a `will-quit` veto left the app alive with a dead run loop; `build` ignored `name`, `id` and `icon` in the config; a dev restart stole focus from your editor on every save.',
      'The small things you hit first: `bunmaska init my-app .`, `<command> --help`, a "run bun install" message instead of a stack trace, Linux builds named for the host architecture with the app version in the `.deb`, `maximize` events on macOS, silent notifications on Linux, template tray icons on macOS.',
      'Bun 1.4: developed and tested on 1.4.2 on all three OSes. The engine-native `bun:ffi` needed one typing shim and no code changes. Packaged apps now ship production React; `dev` keeps the development runtime.',
      'What did not ship: the React starter and the stable-train engine. Both moved to alpha.9 so that this batch of fixes reaches you now.',
    ],
  },
  {
    version: 'alpha.9',
    status: 'shipped',
    title: 'The pre-beta review. Every line, read.',
    note: 'the current release. `npm i bunmaska` gets you this.',
    items: [
      "Every module read line by line against Electron's contract: 669 findings, and a few hundred fixes, each proven by a failing test first. We found more than we would like to admit, which is rather the point of looking.",
      'Quit behaves like Electron: `before-quit`, every window closes (a veto cancels), `will-quit`, `quit`. Cmd+Q and the Dock go through it on macOS, and the quit role works on Linux and Windows.',
      'Leaks and crash classes closed: closed macOS windows are finally released along with their web process, native images are freed on every OS, and a callback that throws through a native frame surfaces as an uncaught exception instead of taking the process down.',
      'Built apps know who they are: a shipped `package.json` gives `app.getName()`, `getVersion()` and `autoUpdater` your identity, `update.json` is signed as well as the artifact, and `build` no longer ships a signing key that happens to sit beside your entry.',
      'One seam between the Electron-shaped API and the three OS backends, enforced by lint instead of by good intentions.',
      'What did not ship: the engine catalogue and the React starter. A beta built on unreviewed code was the worse trade.',
    ],
  },
  {
    version: 'v0.2.0-beta.1',
    status: 'now',
    title: 'Real Electron apps, after a dependency swap',
    note: 'the beta, with two boxes of the bar below still open: stable-train engines hosted with a real update shipped through them, and two weeks of daily use without a crash.',
    items: [
      "Alias `electron` to bunmaska and keep your code: Electron's preloads with `require('electron')` and the sandboxed `process`, structured-clone IPC, a synchronous `contextBridge` with callbacks, load promises, packaged-app paths, `will-navigate` and real `window.open` popups.",
      "Ported for real on macOS with the alias: Electron's minimal-repro, electron-react-boilerplate, todometer (its `better-sqlite3` included), the electron-vite React template and Electron Forge's Vite template run. Apps that put Node in their pages need that code moved to main first.",
      'A second review of every module against Electron: 374 verified findings, fixed one work package at a time, from dialogs, menus and tray to protocol handlers and each platform.',
      'Windows grows up: per-monitor DPI in Electron units, frameless windows that resize and snap, `executeJavaScript` past a strict CSP, web storage kept per app, and the update helper proven on a real swap and relaunch in CI.',
      'An experimental Blink engine on macOS, for apps that need a Chromium-only API, run from the engine store under `dev` and `run`.',
      'The public API frozen in a snapshot CI checks, Bun 1.4.5 or newer (bunmaska now tracks the latest stable Bun), and one `safeStorage` key per app with alpha blobs still readable.',
      'Still open: hosted stable-train engines (the Windows build still outruns the CI runner, and Linux has no publish step yet), the React starter and the serial-port demo module.',
    ],
    exit: 'every box in the bar below',
  },
  {
    version: 'v0.2.0-beta.1',
    status: 'beta',
    title: 'What beta means here: checkable, not vibes',
    note: 'every box below can be verified by you. No box, no beta.',
    items: [
      'The API surface is frozen for the beta line and semver discipline begins.',
      'install > init > dev > build > launch runs end to end in CI on macOS, Linux and Windows, not just unit-green.',
      'Stable-train engines are hosted for Windows and Linux, and the auto-updater has shipped a real update to a real app.',
      'At least five real open-source Electron apps run via dependency swap, and one app we use daily has run for two weeks without a crash.',
      'Docs are complete: every implemented method documented, the parity matrix exact, the migration guide tested against a real app.',
      'Coverage at threshold, zero silent skips, and published size and memory numbers with the methodology attached.',
    ],
  },
  {
    version: 'v1 line',
    status: 'later',
    title: 'After beta',
    note: 'real, but not next. Listed so you know we know.',
    items: [
      'Windows ARM64 (waiting on upstream WinCairo) and a Windows isolated content world.',
      'The macOS pinned-engine spike. System WKWebView stays the default either way.',
      'Delta updates, crash reporting, and a SECURITY.md with a disclosure process.',
      'The event-driven run loop on Linux and Windows, then upstreaming a Bun event-loop API so the pump disappears entirely.',
    ],
  },
];

// The compact "where we are" numbers strip. Update when reality changes;
// the page renders exactly these.
export const snapshot = [
  { value: '23 of 41', label: "Electron's main-process modules" },
  { value: '~70-80%', label: 'weighted API parity' },
  { value: '~2,450', label: 'tests passing · 3-OS CI matrix' },
  { value: '0', label: 'prebuilt native binaries' },
] as const;
