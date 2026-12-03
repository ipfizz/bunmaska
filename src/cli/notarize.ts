// notarytool refuses a bare `.app`, so the bundle is submitted as a ditto zip, then stapled.

import { rmSync } from 'node:fs';
import { runTool } from './run-tool';

/**
 * How notarytool signs in. Never an Apple ID password: notarytool takes one only on its command
 * line, where any local process can read it for the whole `--wait`.
 */
export type NotarizeAuth =
  | { readonly keychainProfile: string }
  | { readonly key: string; readonly keyId: string; readonly issuer?: string };

/** A keychain profile (`xcrun notarytool store-credentials`), else an App Store Connect API key. */
export const notarizeAuthFromEnv = (
  env: Readonly<Record<string, string | undefined>>,
): NotarizeAuth | undefined => {
  const profile = env['BUNMASKA_NOTARIZE_PROFILE'];
  if (profile !== undefined && profile.length > 0) {
    return { keychainProfile: profile };
  }
  const key = env['BUNMASKA_NOTARIZE_KEY'];
  const keyId = env['BUNMASKA_NOTARIZE_KEY_ID'];
  const issuer = env['BUNMASKA_NOTARIZE_ISSUER'];
  if (key === undefined || key.length === 0 || keyId === undefined || keyId.length === 0) {
    return undefined;
  }
  return { key, keyId, ...(issuer !== undefined && issuer.length > 0 ? { issuer } : {}) };
};

/** `ditto -c -k --keepParent` produces the zip layout notarytool expects. */
export const buildDittoArgs = (appPath: string, zipPath: string): string[] => [
  'ditto',
  '-c',
  '-k',
  '--keepParent',
  appPath,
  zipPath,
];

export const buildNotarizeArgs = (zipPath: string, auth: NotarizeAuth): string[] => [
  'xcrun',
  'notarytool',
  'submit',
  zipPath,
  ...('keychainProfile' in auth
    ? ['--keychain-profile', auth.keychainProfile]
    : [
        '--key',
        auth.key,
        '--key-id',
        auth.keyId,
        ...(auth.issuer !== undefined ? ['--issuer', auth.issuer] : []),
      ]),
  '--wait',
];

export const buildStapleArgs = (appPath: string): string[] => [
  'xcrun',
  'stapler',
  'staple',
  appPath,
];

export type ToolRunner = (label: string, argv: string[]) => Promise<void>;

/** Zip, submit (`--wait`), staple; the transient zip is removed even on failure. */
export const notarizeApp = async (
  appPath: string,
  auth: NotarizeAuth,
  run: ToolRunner = runTool,
): Promise<void> => {
  const zipPath = `${appPath}.zip`;
  try {
    await run('ditto', buildDittoArgs(appPath, zipPath));
    await run('notarytool', buildNotarizeArgs(zipPath, auth));
    await run('stapler', buildStapleArgs(appPath));
  } finally {
    rmSync(zipPath, { force: true });
  }
};
