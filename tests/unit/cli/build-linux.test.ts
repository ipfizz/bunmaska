import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildLinuxApp,
  buildDesktopEntry,
  linuxLayout,
  tarballName,
} from '../../../src/cli/build-linux';
import { settled } from '../../helpers/settled';

describe('linuxLayout', () => {
  const layout = linuxLayout('/tmp/out', 'My App');

  test('roots the AppDir at <out>/<Name>', () => {
    expect(layout.appDir).toBe('/tmp/out/My App');
  });

  test('derives a slug from the name', () => {
    expect(layout.slug).toBe('my-app');
  });

  test('takes the package name from the id when the name has no Latin letters', () => {
    expect(linuxLayout('/tmp/out', 'Заметки', 'com.example.notes').slug).toBe('notes');
  });

  test('places the binary in its own usr/lib/<slug> directory', () => {
    expect(layout.binPath).toBe('/tmp/out/My App/usr/lib/my-app/my-app');
  });

  test('puts only the launcher link in the shared usr/bin', () => {
    expect(layout.launcherPath).toBe('/tmp/out/My App/usr/bin/my-app');
  });

  test('places the desktop entry under usr/share/applications', () => {
    expect(layout.desktopPath).toBe('/tmp/out/My App/usr/share/applications/my-app.desktop');
  });

  test('places the icon under hicolor/512x512/apps', () => {
    expect(layout.iconPath).toBe('/tmp/out/My App/usr/share/icons/hicolor/512x512/apps/my-app.png');
  });

  test('bakes engine.id beside the binary', () => {
    expect(layout.engineIdPath).toBe('/tmp/out/My App/usr/lib/my-app/engine.id');
  });
});

describe('tarballName', () => {
  test('tarball is <Name>-linux-x64.tar.gz', () => {
    expect(tarballName('My App', 'x64')).toBe('My App-linux-x64.tar.gz');
    expect(tarballName('My App', 'arm64')).toBe('My App-linux-arm64.tar.gz');
  });
});

describe('buildDesktopEntry', () => {
  const text = buildDesktopEntry({
    name: 'My App',
    slug: 'my-app',
    comment: 'A test app',
  });

  test('starts with the [Desktop Entry] header', () => {
    expect(text.split('\n')[0]).toBe('[Desktop Entry]');
  });

  test('carries the required keys and values', () => {
    expect(text).toContain('Type=Application');
    expect(text).toContain('Name=My App');
    expect(text).toContain('Exec=my-app');
    expect(text).toContain('Icon=my-app');
    expect(text).toContain('Categories=Utility;');
    expect(text).toContain('Terminal=false');
    expect(text).toContain('Comment=A test app');
  });

  test('substitutes the slug into Exec and Icon', () => {
    const other = buildDesktopEntry({
      name: 'Other Thing',
      slug: 'other-thing',
      comment: 'x',
    });
    expect(other).toContain('Name=Other Thing');
    expect(other).toContain('Exec=other-thing');
    expect(other).toContain('Icon=other-thing');
  });

  test('ends with a trailing newline', () => {
    expect(text.endsWith('\n')).toBe(true);
  });
});

describe('buildLinuxApp', () => {
  test('refuses a one-character package name before compiling', async () => {
    const out = mkdtempSync(join(tmpdir(), 'bunmaska-deb-name-'));
    expect(await settled(buildLinuxApp({ entry: 'missing.ts', name: 'X', out }))).toThrow(
      /at least 2 characters/,
    );
  });
});

describe('buildLinuxApp icon', () => {
  test('refuses a bad icon before clearing or compiling anything', async () => {
    const out = mkdtempSync(join(tmpdir(), 'bunmaska-linux-icon-'));
    const icon = join(out, 'logo.png');
    writeFileSync(icon, 'not an image');
    expect(await settled(buildLinuxApp({ entry: 'missing.ts', name: 'Demo', out, icon }))).toThrow(
      /not a PNG/,
    );
    expect(existsSync(join(out, 'linux-x64'))).toBe(false);
  });
});
