import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InvalidArgumentError } from '../../../src/common/errors';
import {
  createPreloadBundler,
  defaultPreloadBundler,
  isBunCli,
  PRELOAD_BUNDLE_MARKER,
} from '../../../src/common/preload-bundle';

const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-preload-real-'));
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(join(dir, name), contents);
  }
  return dir;
};

/** Evaluate a bundle against a fake isolated-world global and return what it left there. */
const run = (code: string): Record<string, unknown> => {
  const scope: Record<string, unknown> = {};
  new Function('globalThis', code)(scope);
  return scope;
};

const ELECTRON_PROBE =
  'globalThis.out = [typeof ipcRenderer.invoke, typeof ipcRenderer.off, typeof contextBridge.exposeInMainWorld, typeof webFrame.insertCSS];\n';
const ELECTRON_SURFACE = ['function', 'function', 'function', 'function'];

describe('defaultPreloadBundler (real Bun bundler)', () => {
  test("runs a CommonJS preload's body and hands require('electron') the bunmaska renderer", () => {
    const dir = project({
      'helper.js': "module.exports = { greet: () => 'hi from helper' };\n",
      'preload.js': `const { ipcRenderer, contextBridge, webFrame } = require('electron');\nglobalThis.greeting = require('./helper.js').greet();\n${ELECTRON_PROBE}`,
    });
    const scope = run(defaultPreloadBundler.bundle(join(dir, 'preload.js')));
    expect(scope['greeting']).toBe('hi from helper');
    expect(scope['out']).toEqual(ELECTRON_SURFACE);
  });

  test("maps an ESM or TypeScript import from 'electron' to the same renderer", () => {
    const dir = project({
      'preload.ts': `import { ipcRenderer, contextBridge, webFrame } from 'electron/renderer';\nconst n: number = 1;\nglobalThis.n = n;\n${ELECTRON_PROBE}`,
    });
    const scope = run(defaultPreloadBundler.bundle(join(dir, 'preload.ts')));
    expect(scope['out']).toEqual(ELECTRON_SURFACE);
    expect(scope['n']).toBe(1);
  });

  test('defines NODE_ENV as development, and as production for a build, like the renderer', () => {
    const dir = project({ 'preload.js': 'globalThis.mode = process.env.NODE_ENV;\n' });
    const preload = join(dir, 'preload.js');
    expect(run(defaultPreloadBundler.bundle(preload))['mode']).toBe('development');
    const forBuild = createPreloadBundler(undefined, 'production');
    expect(run(forBuild.bundle(preload))['mode']).toBe('production');
  });

  test('starts the bundle with the marker a packaged app injects as-is', () => {
    const dir = project({ 'preload.js': 'globalThis.x = 1;\n' });
    expect(defaultPreloadBundler.bundle(join(dir, 'preload.js'))).toStartWith(
      PRELOAD_BUNDLE_MARKER,
    );
  });

  test('throws InvalidArgumentError naming the path when the preload cannot be bundled', () => {
    const dir = project({ 'preload.js': "import './missing.js';\n" });
    const path = join(dir, 'preload.js');
    expect(() => defaultPreloadBundler.bundle(path)).toThrow(InvalidArgumentError);
    expect(() => defaultPreloadBundler.bundle(path)).toThrow(path);
  });

  test("explains a packaged app's missing renderer sources instead of a bare resolve error", () => {
    const dir = project({ 'bridge.js': "require('electron');\n" });
    expect(() => createPreloadBundler(undefined).bundle(join(dir, 'bridge.js'))).toThrow(
      /bunmaska build pre-bundles/,
    );
  });
});

describe('isBunCli', () => {
  test('recognises the Bun CLI binaries', () => {
    for (const exe of ['/usr/local/bin/bun', 'C:\\bun\\bun.exe', '/x/bun-debug', '/x/bunx']) {
      expect(isBunCli(exe)).toBe(true);
    }
  });

  test('never mistakes a compiled app whose name starts with bun- for the CLI', () => {
    expect(isBunCli('/Applications/bun-notes.app/Contents/MacOS/bun-notes')).toBe(false);
    expect(isBunCli('C:\\Apps\\bun-notes.exe')).toBe(false);
  });
});
