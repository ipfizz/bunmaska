import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plistDocument, plistEntry } from './mac-plist';
import { runTool } from './run-tool';

/**
 * `allow-jit` alone: without it a hardened app throws "bun:ffi requires the JIT" (Bun 1.4.2), and
 * the system WebKit and AppKit need nothing more. Never library validation off by default: it lets
 * any dylib the app is tricked into loading run with the app's keychain items and permissions.
 */
export const codesignEntitlements = (extra: readonly string[] = []): string =>
  plistDocument(
    [...new Set(['com.apple.security.cs.allow-jit', ...extra])].map((key) => plistEntry(key, true)),
  );

/**
 * `--options runtime` (the hardened runtime) is required for notarization; `-` signs ad hoc.
 * With no identity the bundle is still sealed ad hoc, minus the hardened runtime: its library
 * validation refuses every dylib without the app's Team ID, and an ad-hoc app has none.
 */
export const buildCodesignArgs = (
  identity: string | undefined,
  appPath: string,
  entitlementsPath: string,
): string[] => [
  '--force',
  '--deep',
  ...(identity === undefined ? [] : ['--options', 'runtime']),
  // Notarization rejects a signature without a secure timestamp; ad-hoc cannot have one.
  ...(identity === undefined || identity === '-' ? [] : ['--timestamp']),
  '--entitlements',
  entitlementsPath,
  '--sign',
  identity ?? '-',
  appPath,
];

export const buildCodesignVerifyArgs = (appPath: string): string[] => [
  '--verify',
  '--deep',
  '--strict',
  appPath,
];

export const codesignApp = async (
  identity: string | undefined,
  appPath: string,
  entitlements: readonly string[] = [],
): Promise<void> => {
  const entitlementsDir = mkdtempSync(join(tmpdir(), 'bunmaska-entitlements-'));
  const entitlementsPath = join(entitlementsDir, 'app.entitlements');
  writeFileSync(entitlementsPath, codesignEntitlements(entitlements));

  try {
    await runTool('codesign', [
      'codesign',
      ...buildCodesignArgs(identity, appPath, entitlementsPath),
    ]);
    await runTool('codesign --verify', ['codesign', ...buildCodesignVerifyArgs(appPath)]);
  } finally {
    rmSync(entitlementsDir, { recursive: true, force: true });
  }
};

export type SignApp = (
  identity: string | undefined,
  appPath: string,
  entitlements?: readonly string[],
) => Promise<void>;
