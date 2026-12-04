import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMacApp } from '../../../src/cli/build-macos';
import { currentArch, currentPlatform } from '../../../src/common/platform';

// `hdiutil verify` checksums the real image; no volume is mounted.
if (currentPlatform() === 'macos') {
  describe('buildMacApp dmg creation (integration)', () => {
    let workDir: string;
    let entry: string;
    let outDir: string;
    let appPath: string;
    let dmgPath: string;
    const name = 'Dmg App';

    beforeAll(async () => {
      workDir = mkdtempSync(join(tmpdir(), 'bunmaska-cli-dmg-'));
      entry = join(workDir, 'entry.ts');
      outDir = join(workDir, 'out');
      writeFileSync(entry, "console.log('hi');\nprocess.exit(0);\n");
      appPath = await buildMacApp({
        entry,
        name,
        id: 'com.example.dmg',
        out: outDir,
        dmg: true,
      });
      dmgPath = join(outDir, `macos-${currentArch()}`, `${name}.dmg`);
    }, 30000);

    afterAll(() => {
      rmSync(workDir, { recursive: true, force: true });
    });

    test('produced the .app bundle', () => {
      expect(appPath).toBe(join(outDir, `macos-${currentArch()}`, `${name}.app`));
      expect(existsSync(appPath)).toBe(true);
    });

    test('produced a non-empty <Name>.dmg next to the .app', () => {
      expect(existsSync(dmgPath)).toBe(true);
      expect(statSync(dmgPath).size).toBeGreaterThan(0);
    });

    test('hdiutil verify passes on the produced .dmg (exitCode 0)', () => {
      const verify = spawnSync('hdiutil', ['verify', dmgPath], { encoding: 'utf8' });
      // It flaked once on macos-latest with nothing kept: say why the next time.
      const output = [
        `hdiutil verify exited ${verify.status}, signal ${verify.signal}, error ${verify.error}`,
        `--- stdout\n${verify.stdout}`,
        `--- stderr\n${verify.stderr}`,
      ].join('\n');
      expect(verify.status, output).toBe(0);
    });

    test('notarizes the signed app before packaging it, so the dmg holds the stapled app', async () => {
      const order: string[] = [];
      await buildMacApp({
        entry,
        name: 'Order App',
        out: join(workDir, 'order'),
        sign: '-',
        dmg: true,
        signApp: async () => {
          order.push('sign');
        },
        notarize: async () => {
          order.push('notarize');
        },
        buildDmg: async () => {
          order.push('dmg');
        },
      });
      expect(order).toEqual(['sign', 'notarize', 'dmg']);
    }, 30000);
  });
}
