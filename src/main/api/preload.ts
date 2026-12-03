import {
  defaultPreloadBundler,
  isBundledPreload,
  type PreloadBundler,
  readPreloadSource,
} from '../../common/preload-bundle';
import { BUNMASKA_VERSION, ELECTRON_COMPAT_VERSION } from '../../common/version';
import { app } from './app';
import { resolveAppFile } from './app-environment';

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

// Parameters, as Electron's sandbox wrapper passes them, so the page world never gains a `process`.
const wrapPreload = (bundle: string): string =>
  `(function (process, global) {\n${bundle}\n})(${JSON.stringify(sandboxedProcess())}, globalThis);`;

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
  return wrapPreload(isBundledPreload(source) ? source : bundler.bundle(absolutePath));
};
