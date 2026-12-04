import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type LogRecord, resetLogger, setLogSink } from '../../../../src/common/logger';
import { PRELOAD_BUNDLE_MARKER, type PreloadBundler } from '../../../../src/common/preload-bundle';
import { ELECTRON_COMPAT_VERSION } from '../../../../src/common/version';
import { PRELOAD_ERROR_CHANNEL } from '../../../../src/common/wire-names';
import { app, resetAppForTesting, setAppEnvironmentForTesting } from '../../../../src/main/api/app';
import { loadPreloadScript, loadWindowPreloads } from '../../../../src/main/api/preload';
import { appEnvironmentAt } from '../../../helpers/app-env';

const tmpPreload = (contents: string, name = 'preload.js'): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-preload-'));
  const path = join(dir, name);
  writeFileSync(path, contents);
  return path;
};

const recordingBundler = (out: string): PreloadBundler & { readonly bundled: string[] } => {
  const bundled: string[] = [];
  return {
    bundled,
    bundle: (absolutePath) => {
      bundled.push(absolutePath);
      return out;
    },
  };
};

/** Run an injected preload the way a document-start script runs, returning its globalThis. */
const runInjected = (script: string): Record<string, unknown> => {
  const scope: Record<string, unknown> = {};
  new Function('globalThis', script)(scope);
  return scope;
};

describe('loadPreloadScript', () => {
  test('returns undefined when no preload is configured', () => {
    expect(loadPreloadScript(undefined)).toBeUndefined();
  });

  test('bundles every preload, a plain CommonJS one included', () => {
    const path = tmpPreload("const { ipcRenderer } = require('electron');\n");
    const bundler = recordingBundler('globalThis.ran = true;');
    expect(runInjected(loadPreloadScript(path, bundler) ?? '')['ran']).toBe(true);
    expect(bundler.bundled).toEqual([path]);
  });

  test('injects a preload that bunmaska build already bundled without bundling it again', () => {
    const path = tmpPreload(`${PRELOAD_BUNDLE_MARKER}globalThis.ran = 'prebuilt';\n`, 'preload.ts');
    const bundler = recordingBundler('globalThis.ran = "again";');
    expect(runInjected(loadPreloadScript(path, bundler) ?? '')['ran']).toBe('prebuilt');
    expect(bundler.bundled).toEqual([]);
  });

  test("gives the preload Electron's sandboxed process and global, never the page", () => {
    const path = tmpPreload('');
    const bundler = recordingBundler('globalThis.seen = { process, same: global === globalThis };');
    const scope = runInjected(loadPreloadScript(path, bundler) ?? '');
    expect(scope['seen']).toEqual({
      process: expect.objectContaining({
        platform: process.platform,
        arch: process.arch,
        type: 'renderer',
        versions: expect.objectContaining({ electron: ELECTRON_COMPAT_VERSION }),
        env: {},
        argv: [],
        contextIsolated: process.platform !== 'win32',
        sandboxed: true,
      }),
      same: true,
    });
    expect(scope['process']).toBeUndefined();
  });

  test("runs a preload's setup on process 'loaded', after the preload and before the page", () => {
    const path = tmpPreload('');
    const bundler = recordingBundler(
      "process.once('loaded', () => { globalThis.order.push('loaded'); }); globalThis.order.push('preload');",
    );
    const scope: Record<string, unknown> = { order: [] };
    new Function('globalThis', loadPreloadScript(path, bundler) ?? '')(scope);
    expect(scope['order']).toEqual(['preload', 'loaded']);
  });

  test('reports a preload that throws to main by its path, and still emits loaded', () => {
    const path = tmpPreload('');
    const bundler = recordingBundler(
      "process.once('loaded', () => { globalThis.loaded = true; }); throw new Error('boom');",
    );
    const reports: unknown[][] = [];
    const scope: Record<string, unknown> = {
      __bunmaska: { invoke: (...args: unknown[]) => reports.push(args) },
    };
    new Function('globalThis', loadPreloadScript(path, bundler) ?? '')(scope);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.[0]).toBe(PRELOAD_ERROR_CHANNEL);
    expect(reports[0]?.[1]).toBe(path);
    expect(String(reports[0]?.[2])).toContain('boom');
    expect(scope['loaded']).toBe(true);
  });

  test("runs a session's frame preloads before the window's own, each in its own wrapper", () => {
    const sessionPreload = tmpPreload(
      `${PRELOAD_BUNDLE_MARKER}globalThis.order.push('session');\n`,
    );
    const own = tmpPreload(`${PRELOAD_BUNDLE_MARKER}globalThis.order.push('window');\n`);
    const scope: Record<string, unknown> = { order: [] };
    new Function('globalThis', loadWindowPreloads([sessionPreload, own]) ?? '')(scope);
    expect(scope['order']).toEqual(['session', 'window']);
    expect(loadWindowPreloads([undefined])).toBeUndefined();
  });

  test("opens the window without a preload that cannot load, logging it as Electron's main does", () => {
    const good = tmpPreload(`${PRELOAD_BUNDLE_MARKER}globalThis.ran = true;\n`);
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    try {
      const scope = runInjected(loadWindowPreloads(['/no/such/preload.js', good]) ?? '');
      expect(scope['ran']).toBe(true);
    } finally {
      resetLogger();
    }
    expect(records.map((r) => r.level)).toEqual(['error']);
    expect(records[0]?.message).toStartWith('Unable to load preload script /no/such/preload.js');
  });

  test('throws naming the path when the preload cannot be read', () => {
    expect(() => loadPreloadScript('/no/such/preload.js')).toThrow(/preload/);
  });
});

describe('loadPreloadScript in a packaged layout', () => {
  test("reads a compiled app's import.meta.dir preload from the files shipped beside it", () => {
    const path = tmpPreload('');
    setAppEnvironmentForTesting(app, appEnvironmentAt(dirname(path)));
    try {
      const bundler = recordingBundler('');
      loadPreloadScript('/$bunfs/root/preload.js', bundler);
      expect(bundler.bundled).toEqual([path]);
    } finally {
      resetAppForTesting(app);
    }
  });

  test('names both the requested and the resolved path when the file is missing', () => {
    const appPath = dirname(tmpPreload(''));
    setAppEnvironmentForTesting(app, appEnvironmentAt(appPath));
    try {
      expect(() => loadPreloadScript('/$bunfs/root/missing.js')).toThrow(
        `${join(appPath, 'missing.js')} (requested as /$bunfs/root/missing.js)`,
      );
    } finally {
      resetAppForTesting(app);
    }
  });
});
