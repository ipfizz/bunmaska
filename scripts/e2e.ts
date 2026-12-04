/**
 * The new-user path end to end: npm pack, `bunmaska init` from the tarball, install it, run the app
 * in dev, build it and launch the built app; each run must answer the scaffold's own ping.
 * Usage: `bun scripts/e2e.ts [--engine <windows engine id>]`. Everything lives in one temp dir.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const REPO = join(import.meta.dir, '..');
const BUN = process.execPath;
const APP = 'e2e-app';
const APP_ID = 'dev.bunmaska.e2e-app';
const MARKER_ENV = 'BUNMASKA_E2E_MARKER';
const LAUNCH_MS = 120_000;
const OS =
  process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';
// npm is a .cmd on Windows, which only cmd.exe runs.
const NPM = OS === 'windows' ? ['cmd.exe', '/d', '/s', '/c', 'npm'] : ['npm'];

/** Writes the ping's reply (or why it failed) to the marker file, then quits. */
const PROBE = [
  '',
  "app.on('browser-window-created', (_event, win) => {",
  "  win.webContents.once('did-finish-load', () => {",
  '    const finish = (text: string): void => {',
  `      writeFileSync(process.env['${MARKER_ENV}'] ?? '', text);`,
  '      app.quit();',
  '    };',
  "    win.webContents.executeJavaScript('window.api.ping()').then(",
  '      (reply: unknown) => finish(String(reply)),',
  "      (error: unknown) => finish('error: ' + String(error)),",
  '    );',
  '  });',
  '});',
  '',
].join('\n');

const say = (text: string): void => {
  process.stdout.write(`e2e: ${text}\n`);
};

const fail = (text: string): never => {
  throw new Error(text);
};

const run = (label: string, cmd: readonly string[], cwd: string, timeoutMs: number): void => {
  say(label);
  const result = Bun.spawnSync([...cmd], {
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
    timeout: timeoutMs,
  });
  if (result.exitCode !== 0) {
    fail(`${label} failed (exit ${result.exitCode ?? `none: stopped after ${timeoutMs} ms`})`);
  }
};

const capture = (cmd: readonly string[]): string => {
  const result = Bun.spawnSync([...cmd], { stderr: 'inherit' });
  return result.exitCode === 0
    ? result.stdout.toString()
    : fail(`${cmd.join(' ')} exited ${result.exitCode}`);
};

const only = (dir: string, suffix: string): string => {
  const found = readdirSync(dir).filter((name) => name.endsWith(suffix));
  return found.length === 1 && found[0] !== undefined
    ? join(dir, found[0])
    : fail(`expected one *${suffix} in ${dir}, found ${JSON.stringify(found)}`);
};

/** The tarball ships only package.json's `files`; returns the packed CLI the `bin` names. */
const unpack = async (tgz: string, into: string): Promise<string> => {
  const archive = new Bun.Archive(Bun.gunzipSync(new Uint8Array(readFileSync(tgz))));
  const names = [...(await archive.files()).keys()];
  const stray = names.filter(
    (name) => !/^package\/(?:package\.json|README\.md|LICENSE|src\/.+)$/.test(name),
  );
  if (stray.length > 0) {
    fail(`the package ships files outside package.json's "files": ${stray.join(', ')}`);
  }
  await archive.extract(into);
  const pkg = JSON.parse(readFileSync(join(into, 'package', 'package.json'), 'utf8')) as {
    bin?: Record<string, string>;
  };
  const cli = join(into, 'package', pkg.bin?.['bunmaska'] ?? 'no-bin');
  return existsSync(cli) ? cli : fail(`the package's bunmaska bin is not in the tarball (${cli})`);
};

/** Points the scaffold at the tarball, adds the probe, and on Windows pins and embeds the engine. */
const patchScaffold = (app: string, tgz: string, engineId: string | undefined): void => {
  const pkgPath = join(app, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { dependencies: Record<string, string> };
  pkg.dependencies['bunmaska'] = `file:../${basename(tgz)}`;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

  const mainPath = join(app, 'src', 'main.ts');
  const main = readFileSync(mainPath, 'utf8');
  writeFileSync(mainPath, `import { writeFileSync } from 'node:fs';\n${main}${PROBE}`);

  if (engineId !== undefined) {
    const configPath = join(app, 'bunmaska.config.ts');
    const anchor = "entry: 'src/main.ts',";
    const config = readFileSync(configPath, 'utf8');
    if (!config.includes(anchor)) {
      fail(`the scaffold's bunmaska.config.ts has no ${anchor} line to pin the engine after`);
    }
    const pin = `engine: { webkit: ${JSON.stringify(engineId)}, embed: true },`;
    writeFileSync(configPath, config.replace(anchor, `${anchor}\n  ${pin}`));
  }
};

const exitedWithin = async (proc: Bun.Subprocess, ms: number): Promise<boolean> =>
  await Promise.race([proc.exited.then(() => true), Bun.sleep(ms).then(() => false)]);

/** How a run is launched; markers stay outside the project, where no dev watcher sees them. */
type Launch = { readonly cwd: string; readonly root: string; readonly env: Record<string, string> };

/**
 * Launches `cmd` and requires the ping's `pong` in its marker file. A `dev` run keeps running
 * after it (the supervisor waits for edits), so it is stopped; a built app must quit with 0.
 */
const expectPong = async (
  label: string,
  cmd: readonly string[],
  { cwd, root, env }: Launch,
  dev: boolean,
): Promise<void> => {
  say(label);
  const marker = join(root, `${label.replaceAll(' ', '-')}.marker`);
  const proc = Bun.spawn([...cmd], {
    cwd,
    env: { ...process.env, ...env, [MARKER_ENV]: marker },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const deadline = Date.now() + LAUNCH_MS;
  while (proc.exitCode === null && !(dev && existsSync(marker)) && Date.now() < deadline) {
    await Bun.sleep(200);
  }
  const quit = proc.exitCode !== null;
  if (!quit) {
    proc.kill();
    if (!(await exitedWithin(proc, 5000))) {
      proc.kill('SIGKILL');
      await proc.exited;
    }
  }
  const answer = existsSync(marker) ? readFileSync(marker, 'utf8') : undefined;
  if (answer === undefined) {
    fail(`${label}: no answer within ${LAUNCH_MS / 1000} s (exit ${proc.exitCode})`);
  }
  if (answer !== 'pong') {
    fail(`${label}: the page answered ${JSON.stringify(answer)}, not "pong"`);
  }
  if (!dev && (!quit || proc.exitCode !== 0)) {
    fail(`${label}: answered, then ${quit ? `exited ${proc.exitCode}` : 'did not quit'}`);
  }
};

/** The .deb's control and payload (dpkg-deb reads what apt would), then the app from the tarball. */
const linuxBuiltApp = (out: string, root: string): string => {
  const deb = only(out, '.deb');
  const info = capture(['dpkg-deb', '--info', deb]);
  const arch = ARCH === 'x64' ? 'amd64' : 'arm64';
  for (const field of [`Package: ${APP}`, `Architecture: ${arch}`, 'Depends: libwebkitgtk-6.0-4']) {
    if (!info.includes(field)) {
      fail(`the .deb control has no "${field}":\n${info}`);
    }
  }
  const contents = capture(['dpkg-deb', '--contents', deb]);
  const usr = ' (?:\\./)?usr/';
  const wanted: readonly [string, RegExp][] = [
    ['an executable app binary', new RegExp(`^-rwxr-xr-x .*${usr}lib/${APP}/${APP}$`, 'm')],
    ['the launcher link', new RegExp(`${usr}bin/${APP} -> \\.\\./lib/${APP}/${APP}$`, 'm')],
    ['the desktop entry', new RegExp(`${usr}share/applications/${APP}\\.desktop$`, 'm')],
    ['the page', new RegExp(`${usr}lib/${APP}/.*index\\.html$`, 'm')],
    ['the preload', new RegExp(`${usr}lib/${APP}/.*preload\\.js$`, 'm')],
  ];
  for (const [what, line] of wanted) {
    if (!line.test(contents)) {
      fail(`the .deb has no ${what}:\n${contents}`);
    }
  }
  const unpacked = join(root, 'unpacked');
  mkdirSync(unpacked);
  run('unpack the .tar.gz', ['tar', '-xzf', only(out, '.tar.gz'), '-C', unpacked], root, 60_000);
  return join(unpacked, APP, 'usr', 'lib', APP, APP);
};

const builtApp = (app: string, root: string): string => {
  const out = join(app, 'out', `${OS}-${OS === 'windows' ? 'x64' : ARCH}`);
  if (OS === 'macos') {
    return join(out, `${APP}.app`, 'Contents', 'MacOS', APP);
  }
  if (OS === 'linux') {
    return linuxBuiltApp(out, root);
  }
  const dir = join(out, APP);
  if (!existsSync(join(dir, 'webkit', 'WebKit2.dll'))) {
    fail(`the Windows build did not embed its engine in ${join(dir, 'webkit')}`);
  }
  return join(dir, `${APP}.exe`);
};

/** Windows may hold a file a just-exited process used for a moment: retry, never throw. */
const removeTree = async (dir: string): Promise<void> => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(250);
    }
  }
  say(`could not remove ${dir}`);
};

const main = async (): Promise<void> => {
  const at = process.argv.indexOf('--engine');
  const engineId = at === -1 ? undefined : process.argv[at + 1];
  if (OS === 'windows' && engineId === undefined) {
    fail('Windows has no system WebKit: pass --engine <id> (bunmaska engine available lists them)');
  }
  const root = mkdtempSync(join(process.env['RUNNER_TEMP'] ?? tmpdir(), 'bunmaska-e2e-'));
  // On a Mac the apps' WebKit data, caches and userData land here, not in the user's Library.
  const home = join(root, 'home');
  mkdirSync(home);
  const env: Record<string, string> = OS === 'macos' ? { HOME: home, CFFIXED_USER_HOME: home } : {};
  try {
    run('npm pack', [...NPM, 'pack', '--pack-destination', root], REPO, 120_000);
    const tgz = only(root, '.tgz');
    const cli = await unpack(tgz, join(root, 'packed'));
    run('bunmaska init', [BUN, cli, 'init', APP, '--id', APP_ID], root, 60_000);
    const app = join(root, APP);
    patchScaffold(app, tgz, engineId);
    run('bun install', [BUN, 'install'], app, 180_000);
    const installed = join(app, 'node_modules', 'bunmaska', 'src', 'cli', 'index.ts');
    if (engineId !== undefined) {
      run(
        `bunmaska engine install ${engineId}`,
        [BUN, installed, 'engine', 'install', engineId],
        app,
        600_000,
      );
    }
    await expectPong('bunmaska dev', [BUN, installed, 'dev'], { cwd: app, root, env }, true);
    run('bun run build', [BUN, 'run', 'build'], app, 600_000);
    const binary = builtApp(app, root);
    await expectPong('built app', [binary], { cwd: app, root, env }, false);
    say(`OK on ${OS}-${ARCH}`);
  } finally {
    await removeTree(root);
    if (OS === 'macos') {
      // cfprefsd keeps AppKit's panel frames in the real home whatever HOME says.
      Bun.spawnSync(['defaults', 'delete', APP_ID], { stdout: 'ignore', stderr: 'ignore' });
      rmSync(join(homedir(), 'Library', 'Preferences', `${APP_ID}.plist`), { force: true });
    }
  }
};

await main();
