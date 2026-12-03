import { describe, expect, test } from 'bun:test';
import { buildInfoPlist } from '../../../src/cli/mac-plist';

describe('buildInfoPlist', () => {
  const plist = buildInfoPlist({
    name: 'My App',
    bundleId: 'com.example.app',
    version: '1.2.3',
  });

  test('is XML with a plist root and a dict', () => {
    expect(plist).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(plist).toContain('<!DOCTYPE plist');
    expect(plist).toContain('<plist version="1.0">');
    expect(plist).toContain('<dict>');
    expect(plist).toContain('</dict>');
    expect(plist.trimEnd().endsWith('</plist>')).toBe(true);
  });

  test('carries the required CFBundle keys', () => {
    for (const key of [
      'CFBundleName',
      'CFBundleDisplayName',
      'CFBundleIdentifier',
      'CFBundleExecutable',
      'CFBundlePackageType',
      'CFBundleInfoDictionaryVersion',
      'CFBundleShortVersionString',
      'CFBundleVersion',
      'LSMinimumSystemVersion',
      'NSHighResolutionCapable',
    ]) {
      expect(plist).toContain(`<key>${key}</key>`);
    }
  });

  test('substitutes the name, id, executable and version', () => {
    expect(plist).toContain('<key>CFBundleName</key>\n  <string>My App</string>');
    expect(plist).toContain('<key>CFBundleDisplayName</key>\n  <string>My App</string>');
    expect(plist).toContain('<key>CFBundleExecutable</key>\n  <string>My App</string>');
    expect(plist).toContain('<key>CFBundleIdentifier</key>\n  <string>com.example.app</string>');
    expect(plist).toContain('<key>CFBundleShortVersionString</key>\n  <string>1.2.3</string>');
    expect(plist).toContain('<key>CFBundleVersion</key>\n  <string>1.2.3</string>');
  });

  test('stamps the numeric core of a prerelease, the only version form macOS accepts', () => {
    const pre = buildInfoPlist({
      name: 'My App',
      bundleId: 'com.example.app',
      version: '2.3.0-beta.1',
    });
    expect(pre).toContain('<key>CFBundleShortVersionString</key>\n  <string>2.3.0</string>');
    expect(pre).toContain('<key>CFBundleVersion</key>\n  <string>2.3.0</string>');
  });

  test('declares an APPL package type and the 6.0 dictionary version', () => {
    expect(plist).toContain('<key>CFBundlePackageType</key>\n  <string>APPL</string>');
    expect(plist).toContain('<key>CFBundleInfoDictionaryVersion</key>\n  <string>6.0</string>');
  });

  test('NSHighResolutionCapable is a true boolean', () => {
    expect(plist).toContain('<key>NSHighResolutionCapable</key>\n  <true/>');
  });

  test('omits the icon key when no icon file is given', () => {
    expect(plist).not.toContain('CFBundleIconFile');
  });

  test('includes the icon key when an icon file is given', () => {
    const withIcon = buildInfoPlist({
      name: 'My App',
      bundleId: 'com.example.app',
      version: '1.2.3',
      iconFile: 'My App.icns',
    });
    expect(withIcon).toContain('<key>CFBundleIconFile</key>\n  <string>My App.icns</string>');
  });

  test('escapes XML-special characters in the name', () => {
    const escaped = buildInfoPlist({
      name: 'A & B <C>',
      bundleId: 'com.example.app',
      version: '1.0.0',
    });
    expect(escaped).toContain('A &amp; B &lt;C&gt;');
    expect(escaped).not.toContain('A & B <C>');
  });
});
