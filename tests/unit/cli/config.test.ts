import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findConfigFile, loadConfig, loadConfigFile } from '../../../src/cli/config';
import { settled } from '../../helpers/settled';

const tmpDirs: string[] = [];
const makeTmpDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-config-'));
  tmpDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('findConfigFile', () => {
  test('returns undefined when no config exists', () => {
    expect(findConfigFile(makeTmpDir())).toBeUndefined();
  });

  test('finds bunmaska.config.mjs', () => {
    const dir = makeTmpDir();
    const path = join(dir, 'bunmaska.config.mjs');
    writeFileSync(path, 'export default {}');
    expect(findConfigFile(dir)).toBe(path);
  });
});

describe('loadConfigFile / loadConfig', () => {
  test('imports a default export and validates it', async () => {
    const dir = makeTmpDir();
    const path = join(dir, 'bunmaska.config.mjs');
    writeFileSync(path, "export default { name: 'Fixture', entry: 'src/main.ts' }");
    expect(await loadConfigFile(path)).toEqual({ name: 'Fixture', entry: 'src/main.ts' });
  });

  test('imports a named "config" export when there is no default', async () => {
    const dir = makeTmpDir();
    const path = join(dir, 'bunmaska.config.mjs');
    writeFileSync(path, "export const config = { name: 'Named' }");
    expect(await loadConfigFile(path)).toEqual({ name: 'Named' });
  });

  test('throws when no usable export is present', async () => {
    const dir = makeTmpDir();
    const path = join(dir, 'bunmaska.config.mjs');
    writeFileSync(path, "export const other = { name: 'x' }");
    expect(await settled(loadConfigFile(path))).toThrow(/expected a default export/);
  });

  test('loadConfig returns an empty config for a project with no config file', async () => {
    expect(await loadConfig(makeTmpDir())).toEqual({ config: {}, configPath: undefined });
  });

  test('loadConfig finds and loads the project config', async () => {
    const dir = makeTmpDir();
    const path = join(dir, 'bunmaska.config.mjs');
    writeFileSync(path, "export default { name: 'Loaded' }");
    expect(await loadConfig(dir)).toEqual({ config: { name: 'Loaded' }, configPath: path });
  });
});

describe('loadConfigFile on an unresolvable import', () => {
  test('says to run bun install instead of dumping the resolver stack', async () => {
    const path = join(makeTmpDir(), 'bunmaska.config.ts');
    // A relative miss, never a bare name: Bun auto-install would fetch a squattable package.
    writeFileSync(
      path,
      "import { defineConfig } from './missing-module.ts';\nexport default defineConfig({});\n",
    );
    expect(await settled(loadConfigFile(path))).toThrow(/Run bun install in/);
  });
});
