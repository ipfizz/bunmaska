// The producer side of `installFromUrl`: one output per feed file (`<id>.tar.zst`, .json, .sig).

import { parseEngineId } from '../common/engine-id';
import { contentHash } from '../common/manifest';
import { signArtifact } from '../common/signature';
import type { RemoteManifest } from './engine-remote';
import { readEngineManifest } from '../common/engine-store';
import { tarZstd } from './tar-zstd';

export type PackedEngine = {
  readonly artifact: Uint8Array;
  readonly manifest: RemoteManifest;
  readonly signature: string;
};

export type PackDeps = {
  readonly compress?: (srcDir: string) => Promise<Uint8Array>;
};

/** Signs with a detached base64 Ed25519 signature over the artifact bytes. */
export const packEngineDir = async (
  engineDir: string,
  privateKeyPem: string,
  deps: PackDeps = {},
): Promise<PackedEngine> => {
  const manifest = readEngineManifest(engineDir);
  parseEngineId(manifest.id);
  // Never pack INSTALLATION_COMPLETE: a store marks an engine installed only after verifying it.
  const compress =
    deps.compress ?? ((dir: string) => tarZstd(dir, '.', ['./INSTALLATION_COMPLETE']));
  const artifact = await compress(engineDir);
  const hash = contentHash(artifact);
  const signature = signArtifact(privateKeyPem, artifact);
  return {
    artifact,
    manifest: { id: manifest.id, hash, size: artifact.length, soname: manifest.soname },
    signature,
  };
};
