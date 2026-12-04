import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InstallSource } from '../../src/common/engine-install';
import { contentHash } from '../../src/common/manifest';

export const ID = 'webkitgtk-6.0-2.52.4-bunmaska1-linux-x64';
export const ID2 = 'webkitgtk-6.0-2.46.0-bunmaska1-linux-x64';

/** Host paths use the OS separator; normalize to '/' so assertions are host-agnostic. */
export const slash = (s: string): string => s.replaceAll('\\', '/');

/** A fake engine tarball payload + its honest manifest hash. */
export const fakeSource = (id: string, body = 'ENGINE-BYTES'): InstallSource => {
  const bytes = new TextEncoder().encode(`${id}:${body}`);
  return { id, bytes, expectedHash: contentHash(bytes) };
};

/** Extract a deterministic engine tree whose engine.json id is the one {@link fakeSource} embedded. */
export const fakeExtract = async (bytes: Uint8Array, destDir: string): Promise<void> => {
  const id = new TextDecoder().decode(bytes).split(':')[0] ?? '';
  mkdirSync(join(destDir, 'lib'), { recursive: true });
  writeFileSync(join(destDir, 'lib', 'libwebkitgtk-6.0.so.4'), bytes);
  writeFileSync(
    join(destDir, 'engine.json'),
    JSON.stringify({ id, soname: 'libwebkitgtk-6.0.so.4' }),
  );
};

/** A valid, already-extracted engine source dir (lib/ + engine.json). */
export const makeEngineDir = (
  parent: string,
  id: string,
  soname = 'libwebkitgtk-6.0.so.4',
): string => {
  const dir = join(parent, `src-${id}`);
  mkdirSync(join(dir, 'lib'), { recursive: true });
  writeFileSync(join(dir, 'lib', soname), 'SO');
  writeFileSync(join(dir, 'engine.json'), JSON.stringify({ id, soname }));
  return dir;
};
