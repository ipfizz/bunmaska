import { describe, expect, test } from 'bun:test';
import * as bunmaskaMain from '../../src/main';
import * as missing from '../../src/main/missing-modules';
import {
  IMPLEMENTED_MODULES,
  isNotImplementedModule,
  KNOWN_ELECTRON_MODULES,
} from '../../src/main/module-list';
import * as bunmaska from '../../src';

/**
 * The barrels are the drop-in-Electron promise, so this file guards the two things
 * tsc cannot: that importing them actually works (src/main/index.ts opens with
 * `import './bootstrap'`, so a cycle or a throwing side effect fails at import time,
 * before any assertion runs), and that every Electron module name resolves at runtime.
 */

const mainExports = new Set(Object.keys(bunmaskaMain));
const rootExports = new Set(Object.keys(bunmaska));
const implemented: ReadonlySet<string> = new Set(IMPLEMENTED_MODULES);

describe('entry barrels', () => {
  test("the root adds only the missing modules' stubs and the default to bunmaska/main", () => {
    expect(mainExports.size).toBeGreaterThan(0);
    const expected = [...mainExports, ...Object.keys(missing), 'default'];
    expect([...rootExports].sort()).toEqual(expected.sort());
  });

  test("the root barrel's `export *` keeps the live bindings identical", () => {
    expect(bunmaska.app).toBe(bunmaskaMain.app);
    expect(bunmaska.App).toBe(bunmaskaMain.App);
    expect(bunmaska.BunmaskaError).toBe(bunmaskaMain.BunmaskaError);
  });

  test('AutoUpdaterImpl is exported so apps can construct a custom-installer updater', () => {
    expect(typeof bunmaskaMain.AutoUpdaterImpl).toBe('function');
    expect(rootExports.has('AutoUpdaterImpl')).toBe(true);
  });

  test.each([
    ...KNOWN_ELECTRON_MODULES,
  ])('%s is exported from the root, for real only when implemented', (name) => {
    const value = (bunmaska as Record<string, unknown>)[name];
    expect(value).toBeDefined();
    expect(isNotImplementedModule(value)).toBe(!implemented.has(name));
    expect((bunmaska.default as Record<string, unknown>)[name]).toBe(value);
  });
});
