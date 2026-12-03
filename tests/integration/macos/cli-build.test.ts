import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildMacApp } from '../../../src/cli/build-macos';
import { currentArch, currentPlatform } from '../../../src/common/platform';

// Compiles a trivial entry into a real .app and runs the binary.
if (currentPlatform() === 'macos') {
  describe('buildMacApp (integration)', () => {
    let workDir: string;
    let entry: string;
    let outDir: string;
    const name = 'Hi App';

    beforeAll(() => {
      workDir = mkdtempSync(join(tmpdir(), 'bunmaska-cli-build-'));
      entry = join(workDir, 'entry.ts');
      outDir = join(workDir, 'out');
      writeFileSync(entry, "console.log('hi');\nprocess.exit(0);\n");
    });

    afterAll(() => {
      rmSync(workDir, { recursive: true, force: true });
    });

    test('produces a structurally valid .app from a trivial entry', async () => {
      const appPath = await buildMacApp({
        entry,
        name,
        id: 'com.example.hi',
        out: outDir,
        version: '2.3.0',
      });

      // Each target builds into its own folder, so one --out holds them all.
      expect(appPath).toBe(join(outDir, `macos-${currentArch()}`, `${name}.app`));
      expect(existsSync(appPath)).toBe(true);

      const infoPlist = join(appPath, 'Contents', 'Info.plist');
      expect(existsSync(infoPlist)).toBe(true);
      const plistText = readFileSync(infoPlist, 'utf8');
      expect(plistText).toContain('<key>CFBundleIdentifier</key>');
      expect(plistText).toContain('com.example.hi');
      expect(plistText).toContain(name);
      expect(plistText).toContain('<key>CFBundleVersion</key>\n  <string>2.3.0</string>');

      const exe = join(appPath, 'Contents', 'MacOS', name);
      expect(existsSync(exe)).toBe(true);
      const resources = join(appPath, 'Contents', 'Resources');
      const manifest = JSON.parse(readFileSync(join(resources, 'package.json'), 'utf8'));
      expect(manifest).toEqual({
        productName: name,
        version: '2.3.0',
        bunmaskaUpdate: { name, channel: 'stable' },
      });
      const mode = statSync(exe).mode;
      // Executable bit set for owner/group/other.
      expect(mode & 0o111).not.toBe(0);

      // LaunchServices must refuse an OS the compiled binary cannot load on.
      const build = spawnSync('vtool', ['-show-build', exe], { encoding: 'utf8' });
      const minos = /minos (\S+)/.exec(build.stdout)?.[1];
      expect(plistText).toContain(`<key>LSMinimumSystemVersion</key>\n  <string>${minos}</string>`);

      // Sealed even unsigned, or Gatekeeper calls a downloaded copy damaged.
      const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', appPath]);
      expect(verify.status).toBe(0);

      // The compiled binary should actually run and print 'hi'.
      const result = spawnSync(exe, [], { encoding: 'utf8' });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('hi');
    }, 30000);

    test('ignores a .env in the folder it is launched from', async () => {
      const probe = join(workDir, 'probe.ts');
      writeFileSync(probe, "console.log('token=' + (process.env['PROBE_TOKEN'] ?? 'unset'));\n");
      const appPath = await buildMacApp({ entry: probe, name: 'Probe', out: join(workDir, 'p') });
      const launchDir = join(workDir, 'launch');
      mkdirSync(launchDir);
      writeFileSync(join(launchDir, '.env'), 'PROBE_TOKEN=leaked\n');
      const run = spawnSync(join(appPath, 'Contents', 'MacOS', 'Probe'), [], {
        cwd: launchDir,
        encoding: 'utf8',
      });
      expect(run.stdout).toContain('token=unset');
    }, 30000);

    test('keeps only code in MacOS: files in Resources, dylibs flat in Frameworks', async () => {
      // Its own folder: an entry ships the folder it sits in.
      const project = mkdtempSync(join(tmpdir(), 'bunmaska-cli-layout-'));
      mkdirSync(join(project, 'native'), { recursive: true });
      writeFileSync(join(project, 'main.ts'), "console.log('hi');\n");
      writeFileSync(join(project, 'index.html'), '<!doctype html>');
      copyFileSync('/usr/lib/libffi-trampolines.dylib', join(project, 'native', 'libdemo.dylib'));
      const appPath = await buildMacApp({
        entry: join(project, 'main.ts'),
        name: 'Layout',
        out: join(project, 'out'),
      });
      const contents = join(appPath, 'Contents');
      expect(readdirSync(join(contents, 'MacOS'))).toEqual(['Layout']);
      expect(existsSync(join(contents, 'Resources', 'index.html'))).toBe(true);
      const link = join(contents, 'Resources', 'native', 'libdemo.dylib');
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(realpathSync(link)).toBe(realpathSync(join(contents, 'Frameworks', 'libdemo.dylib')));
      rmSync(project, { recursive: true, force: true });
    }, 30000);

    test("declares the config's URL schemes and Info.plist keys and signs its entitlements", async () => {
      const appPath = await buildMacApp({
        entry,
        name: 'Mac Config',
        out: join(workDir, 'mac-config'),
        mac: {
          protocols: ['bunmaska-probe'],
          extendInfo: { NSCameraUsageDescription: 'Calls use the camera.', LSUIElement: true },
          entitlements: ['com.apple.security.device.camera'],
        },
      });
      const plist = join(appPath, 'Contents', 'Info.plist');
      const info = JSON.parse(
        spawnSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }).stdout,
      );
      expect(info.CFBundleURLTypes).toEqual([
        { CFBundleURLName: 'com.bunmaska.mac-config', CFBundleURLSchemes: ['bunmaska-probe'] },
      ]);
      expect(info.NSCameraUsageDescription).toBe('Calls use the camera.');
      expect(info.LSUIElement).toBe(true);
      const signed = spawnSync('codesign', ['-d', '--entitlements', '-', '--xml', appPath], {
        encoding: 'utf8',
      });
      expect(signed.stdout).toContain('<key>com.apple.security.device.camera</key><true/>');
    }, 30000);

    test('replaces an earlier bundle instead of merging into it', async () => {
      const out = join(workDir, 'rebuild');
      const stale = join(out, `macos-${currentArch()}`, 'Re App.app', 'Contents', 'stale.html');
      mkdirSync(dirname(stale), { recursive: true });
      writeFileSync(stale, 'old');
      writeFileSync(join(dirname(stale), 'Info.plist'), '<plist/>');
      await buildMacApp({ entry, name: 'Re App', out });
      expect(existsSync(stale)).toBe(false);
    }, 30000);

    test('compiles with the running Bun, not whichever bun is on PATH', () => {
      const builder = join(import.meta.dir, '../../../src/cli/build-macos.ts');
      const script = `const { buildMacApp } = await import(${JSON.stringify(builder)});
        await buildMacApp({ entry: ${JSON.stringify(entry)}, name: 'No Path', out: ${JSON.stringify(join(workDir, 'nopath'))} });`;
      const run = spawnSync(process.execPath, ['-e', script], {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin' },
      });
      expect(run.stderr).toBe('');
      expect(
        existsSync(
          join(
            workDir,
            'nopath',
            `macos-${currentArch()}`,
            'No Path.app',
            'Contents',
            'MacOS',
            'No Path',
          ),
        ),
      ).toBe(true);
    }, 30000);

    test('defaults the bundle id from the name when --id is omitted', async () => {
      const appPath = await buildMacApp({
        entry,
        name: 'Defaulted',
        out: join(workDir, 'out2'),
      });
      const plistText = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8');
      expect(plistText).toContain('com.bunmaska.defaulted');
    }, 30000);
  });
}
