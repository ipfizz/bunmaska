import { describe, expect, test } from 'bun:test';
import {
  buildCodesignArgs,
  buildCodesignVerifyArgs,
  codesignEntitlements,
} from '../../../src/cli/mac-codesign';

describe('buildCodesignArgs', () => {
  const appPath = '/tmp/out/My App.app';
  const entitlements = '/tmp/ent/app.entitlements';

  test('signs a Developer ID bundle with the hardened runtime and a secure timestamp', () => {
    const identity = 'Developer ID Application: Jane Doe (TEAMID123)';
    expect(buildCodesignArgs(identity, appPath, entitlements)).toEqual([
      '--force',
      '--deep',
      '--options',
      'runtime',
      '--timestamp',
      '--entitlements',
      entitlements,
      '--sign',
      identity,
      appPath,
    ]);
  });

  test('an ad-hoc signature asks for no timestamp', () => {
    const args = buildCodesignArgs('-', appPath, entitlements);
    expect(args).not.toContain('--timestamp');
    expect(args.slice(-2)).toEqual(['-', appPath]);
  });

  test('with no identity, seals ad hoc without the hardened runtime, whose checks refuse unsigned dylibs', () => {
    const args = buildCodesignArgs(undefined, appPath, entitlements);
    expect(args).not.toContain('runtime');
    expect(args).not.toContain('--timestamp');
    expect(args.slice(-2)).toEqual(['-', appPath]);
  });
});

describe('codesignEntitlements', () => {
  test('grants only allow-jit, all bun:ffi and the system WebKit need under the hardened runtime', () => {
    const plist = codesignEntitlements();
    expect([...plist.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1])).toEqual([
      'com.apple.security.cs.allow-jit',
    ]);
    expect(plist).toContain('<key>com.apple.security.cs.allow-jit</key>\n  <true/>');
  });

  test('grants each entitlement the app asks for in its config', () => {
    expect(codesignEntitlements(['com.apple.security.device.camera'])).toContain(
      '<key>com.apple.security.device.camera</key>\n  <true/>',
    );
  });
});

describe('buildCodesignVerifyArgs', () => {
  test('verifies strictly, nested code included', () => {
    const appPath = '/tmp/out/My App.app';
    expect(buildCodesignVerifyArgs(appPath)).toEqual(['--verify', '--deep', '--strict', appPath]);
  });
});
