import {
  defaultPreloadBundler,
  isBundledPreload,
  type PreloadBundler,
  readPreloadSource,
} from '../../common/preload-bundle';
import { createLogger } from '../../common/logger';
import { BUNMASKA_VERSION, ELECTRON_COMPAT_VERSION } from '../../common/version';
import { PRELOAD_ERROR_CHANNEL } from '../../common/wire-names';
import { app } from './app';
import { resolveAppFile } from './app-environment';

const log = createLogger('preload');

/** The `process` a sandboxed Electron preload sees; only Windows shares the page's world. */
const sandboxedProcess = (): Record<string, unknown> => ({
  platform: process.platform,
  arch: process.arch,
  type: 'renderer',
  versions: {
    node: process.versions.node,
    bun: process.versions.bun,
    electron: ELECTRON_COMPAT_VERSION,
    bunmaska: BUNMASKA_VERSION,
  },
  env: {},
  argv: [],
  contextIsolated: process.platform !== 'win32',
  sandboxed: true,
});

/** Electron's sandboxed `process` is an EventEmitter: a preload may set itself up on `loaded`. */
const emitterSource = (props: Record<string, unknown>): string => `(function (p) {
  var events = {};
  var off = function (name, fn) {
    var list = events[name] || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] === fn || list[i].listener === fn) { list.splice(i, 1); break; }
    }
    return p;
  };
  p.on = p.addListener = function (name, fn) { (events[name] = events[name] || []).push(fn); return p; };
  p.once = function (name, fn) {
    var once = function () { off(name, once); return fn.apply(p, arguments); };
    once.listener = fn;
    return p.on(name, once);
  };
  p.off = p.removeListener = off;
  p.removeAllListeners = function (name) { if (name === undefined) { events = {}; } else { delete events[name]; } return p; };
  p.listenerCount = function (name) { return (events[name] || []).length; };
  p.emit = function (name) {
    var args = Array.prototype.slice.call(arguments, 1), list = (events[name] || []).slice();
    for (var i = 0; i < list.length; i += 1) { list[i].apply(p, args); }
    return list.length > 0;
  };
  return p;
})(${JSON.stringify(props)})`;

/**
 * Parameters, as Electron's sandbox wrapper passes them, so the page world never gains a `process`.
 * As Electron does, a preload that throws is reported by path (to main's stderr) and `loaded` is
 * still emitted once the preload has run.
 */
const wrapPreload = (bundle: string, path: string): string =>
  `(function (process, global) {
try {
${bundle}
} catch (error) {
  var bridge = global.__bunmaska;
  if (bridge) { bridge.invoke(${JSON.stringify(PRELOAD_ERROR_CHANNEL)}, ${JSON.stringify(path)}, String((error && error.stack) || error)); }
}
process.emit('loaded');
})(${emitterSource(sandboxedProcess())}, globalThis);`;

/** The classic-script source for `webPreferences.preload`, or `undefined` when unset. */
export const loadPreloadScript = (
  preload: string | undefined,
  bundler: PreloadBundler = defaultPreloadBundler,
): string | undefined => {
  if (preload === undefined) {
    return undefined;
  }
  const absolutePath = resolveAppFile(preload, app.getAppPath());
  const source = readPreloadSource(absolutePath, preload);
  return wrapPreload(
    isBundledPreload(source) ? source : bundler.bundle(absolutePath),
    absolutePath,
  );
};

/**
 * A window's scripts: its session's frame preloads, then its own, each wrapped on its own. As in
 * Electron, a preload that cannot be read or bundled is logged and the window opens without it.
 */
export const loadWindowPreloads = (
  paths: readonly (string | undefined)[],
  bundler: PreloadBundler = defaultPreloadBundler,
): string | undefined => {
  const scripts = paths.flatMap((path) => {
    try {
      return loadPreloadScript(path, bundler) ?? [];
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log.error(`Unable to load preload script ${String(path)}: ${reason}`);
      return [];
    }
  });
  return scripts.length > 0 ? scripts.join('\n') : undefined;
};
