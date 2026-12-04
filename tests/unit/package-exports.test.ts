import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from '../../src';

describe('package exports', () => {
  test.each([
    'bunmaska',
    'bunmaska/main',
    'bunmaska/renderer',
    'bunmaska/config',
    'bunmaska/electron',
  ])('%s resolves for require(), not only import', (specifier) => {
    expect(require.resolve(specifier)).toEndWith('.ts');
  });
});

describe('the "electron": "npm:bunmaska" alias', () => {
  const project = mkdtempSync(join(tmpdir(), 'bunmaska-alias-'));
  mkdirSync(join(project, 'node_modules'));
  symlinkSync(join(import.meta.dir, '..', '..'), join(project, 'node_modules', 'electron'), 'dir');
  afterAll(() => rmSync(project, { recursive: true, force: true }));

  test('a default import gets the electron object', async () => {
    const entry = join(project, 'default-import.ts');
    writeFileSync(entry, "import electron from 'electron';\nexport const result = electron;\n");
    const { result } = (await import(entry)) as { result: { app: unknown } };
    expect(result.app).toBe(app);
  });

  test('require() destructures modules, and a missing one throws only when used', () => {
    const entry = join(project, 'require.cjs');
    writeFileSync(
      entry,
      "const { app, net } = require('electron');\nmodule.exports = { app, net };\n",
    );
    const { app: required, net } = require(entry) as { app: unknown; net: { fetch(): void } };
    expect(required).toBe(app);
    expect(() => net.fetch()).toThrow("'net' is out of scope by design");
  });
});
