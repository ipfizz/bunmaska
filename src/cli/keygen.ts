/**
 * `bunmaska keygen`: generates the Ed25519 update-signing pair that
 * `build --update-key` signs with and the runtime `autoUpdater` verifies against.
 */

import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateSigningKeyPair } from '../common/signature';

/** Fixed file names so docs and build flags can reference them verbatim. */
export const PRIVATE_KEY_FILE = 'update-signing-key.pem';
export const PUBLIC_KEY_FILE = 'update-public-key.pem';

export type KeygenIo = {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

/**
 * Write the public key into `dir` and the private key into `privateDir` (default: `dir` too);
 * refuses to overwrite existing key files.
 */
export const runKeygen = (dir: string, io: KeygenIo, privateDir: string = dir): number => {
  const privatePath = join(privateDir, PRIVATE_KEY_FILE);
  const publicPath = join(dir, PUBLIC_KEY_FILE);
  for (const path of [privatePath, publicPath]) {
    // lstat, not exists: a dangling symlink here would receive the private key.
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
      io.err(`bunmaska keygen: refusing to overwrite ${path}`);
      return 1;
    }
  }
  const pair = generateSigningKeyPair();
  mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  mkdirSync(dir, { recursive: true });
  writeFileSync(privatePath, pair.privateKey, { mode: 0o600, flag: 'wx' });
  writeFileSync(publicPath, pair.publicKey, { flag: 'wx' });
  io.out(privatePath);
  io.out(publicPath);
  io.out(
    `Bake ${PUBLIC_KEY_FILE} into your app via autoUpdater.setFeedURL({ url, publicKey }). ` +
      `${PRIVATE_KEY_FILE} signs releases (bunmaska build --update --update-key ${privatePath}); ` +
      'it must never ship in the app and must stay out of git: anyone holding it can sign updates.',
  );
  return 0;
};
