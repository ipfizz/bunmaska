/** Bundles every preload to one classic IIFE, in process, for the runtime and `bunmaska build` (D046). */

import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { InvalidArgumentError } from './errors';

/** First line of every bundle: a preload file that starts with it is injected as-is. */
export const PRELOAD_BUNDLE_MARKER = '// bunmaska: bundled preload\n';

/** Read a preload file as UTF-8, naming the path (and the one the app passed) on failure. */
export const readPreloadSource = (absolutePath: string, requested = absolutePath): string => {
  try {
    return readFileSync(absolutePath, 'utf8');
  } catch (cause) {
    const asked = requested === absolutePath ? '' : ` (requested as ${requested})`;
    throw new InvalidArgumentError(
      `failed to read webPreferences.preload at ${absolutePath}${asked}`,
      { cause },
    );
  }
};

/** Whether `source` was already bundled (by `bunmaska build`), so it must not be bundled again. */
export const isBundledPreload = (source: string): boolean =>
  source.startsWith(PRELOAD_BUNDLE_MARKER);

/** Whether `execPath` is the Bun CLI; a compiled app's binary (even one named `bun-*`) is not. */
export const isBunCli = (execPath: string): boolean =>
  /(?:^|[\\/])bunx?(?:-debug|-profile)?(?:\.exe)?$/i.test(execPath);

/** A seam that turns a preload file into a single classic-script string. */
export type PreloadBundler = {
  /** Bundle the file at `absolutePath`; throws InvalidArgumentError naming the path. */
  readonly bundle: (absolutePath: string) => string;
};

// The virtual entry imports the preload: Bun's IIFE never runs a CommonJS entry's own body.
const VIRTUAL_ENTRY = '__bunmaska_preload_entry__.js';
const BUNDLE_TIMEOUT_MS = 60_000;

/**
 * Bun.build is async-only and `new BrowserWindow` is synchronous, so the build runs in a worker
 * while the caller blocks on Atomics.wait. Works under the CLI and inside a compiled app.
 */
const WORKER_SOURCE = `self.onmessage = async function (event) {
  var data = event.data;
  var reply;
  try {
    var plugin = {
      name: 'bunmaska-electron',
      setup: function (build) {
        build.onResolve({ filter: /^(?:electron(?:\\/(?:renderer|common))?|bunmaska\\/renderer)$/ }, function (args) {
          if (data.renderer === undefined) {
            throw new Error(
              "'" + args.path + "' resolves only where bunmaska's renderer sources are on disk. " +
                'bunmaska build pre-bundles a preload whose path contains "preload" or that ' +
                'bunmaska.config lists under "preload"; do either for this one.'
            );
          }
          return { path: data.renderer };
        });
      }
    };
    var files = {};
    files[data.entry] = 'import ' + JSON.stringify('./' + data.name) + ';';
    var result = await Bun.build({
      entrypoints: [data.entry],
      files: files,
      target: 'browser',
      format: 'iife',
      define: { 'process.env.NODE_ENV': JSON.stringify(data.nodeEnv) },
      plugins: [plugin],
      throw: false
    });
    reply = result.success
      ? { ok: true, code: await result.outputs[0].text() }
      : { ok: false, error: result.logs.map(String).join('\\n') };
  } catch (error) {
    reply = { ok: false, error: String((error && error.message) || error) };
  }
  data.port.postMessage(reply);
  Atomics.store(data.flag, 0, 1);
  Atomics.notify(data.flag, 0);
};`;

type BundleReply =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly error: string };

let workerUrl: string | undefined;

/** What a bundle's `process.env.NODE_ENV` reads; Bun's browser build would bake `development`. */
type NodeEnv = 'development' | 'production';

const runBuild = (
  absolutePath: string,
  renderer: string | undefined,
  nodeEnv: NodeEnv,
): BundleReply => {
  workerUrl ??= URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
  const worker = new Worker(workerUrl);
  const { port1, port2 } = new MessageChannel();
  const flag = new Int32Array(new SharedArrayBuffer(4));
  try {
    worker.postMessage(
      {
        port: port2,
        flag,
        entry: join(dirname(absolutePath), VIRTUAL_ENTRY),
        name: basename(absolutePath),
        renderer,
        nodeEnv,
      },
      [port2],
    );
    if (Atomics.wait(flag, 0, 0, BUNDLE_TIMEOUT_MS) === 'timed-out') {
      return { ok: false, error: `the bundler did not finish within ${BUNDLE_TIMEOUT_MS} ms` };
    }
    const reply = receiveMessageOnPort(port1)?.message as BundleReply | undefined;
    return reply ?? { ok: false, error: 'the bundler worker sent no result' };
  } finally {
    worker.terminate();
    port1.close();
  }
};

/** A bundler mapping `electron` and `bunmaska/renderer` to `rendererEntry` (absent in a compiled app). */
export const createPreloadBundler = (
  rendererEntry: string | undefined,
  nodeEnv: NodeEnv = 'development',
): PreloadBundler => ({
  bundle: (absolutePath) => {
    const reply = runBuild(absolutePath, rendererEntry, nodeEnv);
    if (!reply.ok) {
      throw new InvalidArgumentError(
        `failed to bundle webPreferences.preload at ${absolutePath}\n${reply.error}`,
      );
    }
    return PRELOAD_BUNDLE_MARKER + reply.code;
  },
});

/** bunmaska's renderer entry, when its sources are on disk (never inside a compiled app). */
const rendererEntryOnDisk = (): string | undefined => {
  const entry = join(import.meta.dir, '..', 'renderer', 'index.ts');
  return existsSync(entry) ? entry : undefined;
};

/** The runtime bundler: development under the Bun CLI (`bunmaska dev`, `run`), else production. */
export const defaultPreloadBundler: PreloadBundler = {
  bundle: (absolutePath) =>
    createPreloadBundler(
      rendererEntryOnDisk(),
      isBunCli(process.execPath) ? 'development' : 'production',
    ).bundle(absolutePath),
};

/** `bunmaska build`'s bundler: production, as the renderer build defines it. */
export const buildPreloadBundler: PreloadBundler = {
  bundle: (absolutePath) =>
    createPreloadBundler(rendererEntryOnDisk(), 'production').bundle(absolutePath),
};
