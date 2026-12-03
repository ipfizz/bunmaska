import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLinuxApp } from '../../../src/cli/build-linux';
import { currentPlatform } from '../../../src/common/platform';

/** Members of a gzipped tar: name, mode, owner uid and typeflag (`x` = pax header). */
const tarMembers = (
  gz: Uint8Array,
): { name: string; mode: number; uid: number; type: string; body: string }[] => {
  const tar = Bun.gunzipSync(new Uint8Array(gz));
  const text = (from: number, to: number): string =>
    new TextDecoder().decode(tar.subarray(from, to)).replace(/\0.*$/s, '');
  const members = [];
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const size = Number.parseInt(text(at + 124, at + 136), 8);
    members.push({
      name: text(at, at + 100),
      mode: Number.parseInt(text(at + 100, at + 108), 8),
      uid: Number.parseInt(text(at + 108, at + 116), 8),
      type: text(at + 156, at + 157),
      body: text(at + 512, at + 512 + size),
    });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return members;
};

/** The bytes of one member of an `ar` archive (a `.deb`). */
const arMember = (ar: Uint8Array, wanted: string): Uint8Array => {
  for (let at = 8; at < ar.length; ) {
    const name = new TextDecoder().decode(ar.subarray(at, at + 16)).trim();
    const size = Number.parseInt(new TextDecoder().decode(ar.subarray(at + 48, at + 58)), 10);
    if (name === wanted) {
      return ar.subarray(at + 60, at + 60 + size);
    }
    at += 60 + size + (size % 2);
  }
  throw new Error(`no ${wanted} in the ar archive`);
};

// Cross-compiles for Linux from macOS, so the binary must be an ELF, not a host Mach-O.
if (currentPlatform() === 'macos') {
  describe('buildLinuxApp cross-compile (integration)', () => {
    let workDir: string;
    let outDir: string;
    const name = 'Test App';
    let result: { appDir: string; tarball: string; deb?: string };
    let umask = 0o022;

    beforeAll(async () => {
      // A strict umask must not reach the package: dpkg installs the archived modes.
      umask = process.umask(0o077);
      workDir = mkdtempSync(join(tmpdir(), 'bunmaska-cli-build-linux-'));
      outDir = join(workDir, 'out');
      const entry = join(workDir, 'entry.ts');
      await Bun.write(entry, "console.log('hi');\nprocess.exit(0);\n");
      result = await buildLinuxApp({
        arch: 'x64',
        entry,
        name,
        id: 'com.example.testapp',
        out: outDir,
      });
    }, 30000);

    afterAll(() => {
      process.umask(umask);
      rmSync(workDir, { recursive: true, force: true });
    });

    test('compiles the binary into usr/lib/<slug> and links usr/bin/<slug> to it', () => {
      const binPath = join(result.appDir, 'usr', 'lib', 'test-app', 'test-app');
      const launcher = join(result.appDir, 'usr', 'bin', 'test-app');
      expect(lstatSync(launcher).isSymbolicLink()).toBe(true);
      expect(readlinkSync(launcher)).toBe('../lib/test-app/test-app');
      const info = statSync(binPath);
      expect(info.isFile()).toBe(true);
      expect(info.size).toBeGreaterThan(0);
      // Executable bit set.
      expect(info.mode & 0o111).not.toBe(0);
    });

    test('the compiled binary is a Linux ELF (magic 7f 45 4c 46)', () => {
      const binPath = join(result.appDir, 'usr', 'lib', 'test-app', 'test-app');
      const buf = readFileSync(binPath);
      expect(buf[0]).toBe(0x7f);
      expect(buf[1]).toBe(0x45); // 'E'
      expect(buf[2]).toBe(0x4c); // 'L'
      expect(buf[3]).toBe(0x46); // 'F'
    });

    test('writes a .desktop entry with the right Name and Exec', () => {
      const desktopPath = join(result.appDir, 'usr', 'share', 'applications', 'test-app.desktop');
      const text = readFileSync(desktopPath, 'utf8');
      expect(text).toContain('[Desktop Entry]');
      expect(text).toContain('Name=Test App');
      expect(text).toContain('Exec=test-app');
    });

    test('produces a non-empty .tar.gz listing the expected entries', () => {
      const info = statSync(result.tarball);
      expect(info.isFile()).toBe(true);
      expect(info.size).toBeGreaterThan(0);
      expect(result.tarball.endsWith('Test App-linux-x64.tar.gz')).toBe(true);

      const listing = spawnSync('tar', ['tzf', result.tarball], {
        encoding: 'utf8',
      });
      expect(listing.status).toBe(0);
      expect(listing.stdout).toContain('usr/lib/test-app/test-app');
      expect(listing.stdout).toContain('usr/lib/test-app/package.json');
      expect(listing.stdout).toContain('usr/share/applications/test-app.desktop');
      // A second app's package must not collide: usr/bin holds only this app's launcher.
      const inBin = listing.stdout.split('\n').filter((entry) => /\/usr\/bin\/./.test(entry));
      expect(inBin).toEqual(['Test App/usr/bin/test-app']);
    });

    test('produces a non-empty .deb whose ar members are debian-binary/control/data', () => {
      expect(result.deb).toBeDefined();
      const debPath = result.deb as string;
      const info = statSync(debPath);
      expect(info.isFile()).toBe(true);
      expect(info.size).toBeGreaterThan(0);

      const listing = spawnSync('ar', ['t', debPath], { encoding: 'utf8' });
      expect(listing.status).toBe(0);
      expect(listing.stdout).toContain('debian-binary');
      expect(listing.stdout).toContain('control.tar.gz');
      expect(listing.stdout).toContain('data.tar.gz');
      expect(readdirSync(join(outDir, 'linux-x64')).filter((name) => name.startsWith('.'))).toEqual(
        [],
      );
    });

    test('a rebuild drops files the previous build shipped', async () => {
      const stale = join(result.appDir, 'usr', 'lib', 'test-app', 'stale.html');
      writeFileSync(stale, 'old');
      await buildLinuxApp({ arch: 'x64', entry: join(workDir, 'entry.ts'), name, out: outDir });
      expect(existsSync(stale)).toBe(false);
    }, 30000);

    test('archives every file readable by all users, whatever the build umask', () => {
      const deb = readFileSync(result.deb as string);
      for (const gz of [readFileSync(result.tarball), arMember(deb, 'data.tar.gz')]) {
        for (const member of tarMembers(gz).filter((m) => m.type !== 'x' && m.type !== '2')) {
          const runnable =
            member.type === '5' || /(^|\/)usr\/lib\/test-app\/test-app$/.test(member.name);
          expect([member.name, member.mode & 0o777]).toEqual([
            member.name,
            runnable ? 0o755 : 0o644,
          ]);
        }
      }
    });

    test('archives carry no AppleDouble files, xattrs or builder ownership', () => {
      const deb = readFileSync(result.deb as string);
      for (const gz of [readFileSync(result.tarball), arMember(deb, 'data.tar.gz')]) {
        for (const member of tarMembers(gz)) {
          expect(member.name).not.toMatch(/(^|\/)\._/);
          expect(member.body).not.toContain('xattr');
          if (member.type !== 'x') {
            expect(member.uid).toBe(0);
          }
        }
      }
    });
  });
}
