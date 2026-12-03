import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTool } from './run-tool';

/**
 * `allow-jit` is mandatory: without it a hardened app throws "bun:ffi requires the JIT"
 * (Bun 1.4.2); the system WebKit/AppKit load with it alone. `disable-library-validation`
 * lets the app dlopen dylibs its team did not sign (user native modules).
 * ponytail: the two extra grants ship by default; make them config opt-ins
 */
export const codesignEntitlements = (): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
</dict>
</plist>
`;

/** `--options runtime` (the hardened runtime) is required for notarization; `-` signs ad hoc. */
export const buildCodesignArgs = (
  identity: string,
  appPath: string,
  entitlementsPath: string,
): string[] => [
  '--force',
  '--deep',
  '--options',
  'runtime',
  // Notarization rejects a signature without a secure timestamp; ad-hoc cannot have one.
  ...(identity === '-' ? [] : ['--timestamp']),
  '--entitlements',
  entitlementsPath,
  '--sign',
  identity,
  appPath,
];

export const buildCodesignVerifyArgs = (appPath: string): string[] => [
  '--verify',
  '--strict',
  appPath,
];

export const codesignApp = async (identity: string, appPath: string): Promise<void> => {
  const entitlementsDir = mkdtempSync(join(tmpdir(), 'bunmaska-entitlements-'));
  const entitlementsPath = join(entitlementsDir, 'app.entitlements');
  writeFileSync(entitlementsPath, codesignEntitlements());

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

export type SignApp = (identity: string, appPath: string) => Promise<void>;
