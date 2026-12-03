// notarytool refuses a bare `.app`, so the bundle is submitted as a ditto zip, then stapled.

import { rmSync } from 'node:fs';
import { runTool } from './run-tool';

export type NotarizeCredentials = {
  readonly appleId: string;
  readonly teamId: string;
  readonly password: string;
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

/** `password` is an app-specific password. */
export const buildNotarizeArgs = (zipPath: string, creds: NotarizeCredentials): string[] => [
  'xcrun',
  'notarytool',
  'submit',
  zipPath,
  '--apple-id',
  creds.appleId,
  '--team-id',
  creds.teamId,
  '--password',
  creds.password,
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
  creds: NotarizeCredentials,
  run: ToolRunner = runTool,
): Promise<void> => {
  const zipPath = `${appPath}.zip`;
  try {
    await run('ditto', buildDittoArgs(appPath, zipPath));
    await run('notarytool', buildNotarizeArgs(zipPath, creds));
    await run('stapler', buildStapleArgs(appPath));
  } finally {
    rmSync(zipPath, { force: true });
  }
};
