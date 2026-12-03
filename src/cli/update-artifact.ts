/** `build --update`: the feed's `.tar.zst` and `update.json`, plus a `.sig` for each when signing. */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  type ArtifactOs,
  type ArtifactSpec,
  artifactFileName,
  contentHash,
  parseUpdateManifest,
  serializeUpdateManifest,
  type UpdateManifest,
} from '../common/manifest';
import type { Arch } from '../common/platform';
import { signArtifact } from '../common/signature';
import { tarZstd } from './tar-zstd';

export type UpdateArtifactSpec = {
  /** Path to the built bundle (the `.app` directory or the Linux AppDir). */
  readonly bundlePath: string;
  /** Directory to write the `.tar.zst` and `update.json` into. */
  readonly outDir: string;
  readonly name: string;
  readonly version: string;
  readonly channel: string;
  readonly os: ArtifactOs;
  readonly arch: Arch;
  /** PEM Ed25519 private key; when set, `.sig`s are written beside the artifact and `update.json`. */
  readonly signingKeyPem?: string;
};

export type UpdateArtifactDeps = {
  readonly tarZst: (bundlePath: string, outPath: string) => Promise<void>;
  readonly readBytes: (path: string) => Uint8Array;
  readonly writeText: (path: string, text: string) => void;
  /** A file's text, or `undefined` when it does not exist. */
  readonly readText?: (path: string) => string | undefined;
};

const toArtifactSpec = (spec: UpdateArtifactSpec): ArtifactSpec => ({
  name: spec.name,
  channel: spec.channel,
  os: spec.os,
  arch: spec.arch,
});

export const buildUpdateManifest = (
  spec: UpdateArtifactSpec,
  bytes: Uint8Array,
): UpdateManifest => ({
  name: spec.name,
  version: spec.version,
  channel: spec.channel,
  os: spec.os,
  arch: spec.arch,
  hash: contentHash(bytes),
  size: bytes.length,
  artifact: artifactFileName(toArtifactSpec(spec), 'tar.zst'),
});

export type UpdateArtifactResult = {
  readonly artifactPath: string;
  readonly manifestPath: string;
  readonly manifest: UpdateManifest;
  /** Present only when the spec carried a signing key. */
  readonly sigPath?: string;
  /** `update.json.sig`; present only when the spec carried a signing key. */
  readonly manifestSigPath?: string;
};

const defaultDeps: UpdateArtifactDeps = {
  tarZst: async (bundlePath, outPath) => {
    writeFileSync(outPath, await tarZstd(dirname(bundlePath), basename(bundlePath)));
  },
  readBytes: (path) => readFileSync(path),
  writeText: (path, text) => {
    writeFileSync(path, text);
  },
  readText: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
};

/** One update.json per out dir: building another target into it would replace this feed. */
const assertOwnFeed = (manifestPath: string, spec: UpdateArtifactSpec, existing?: string): void => {
  let other: UpdateManifest;
  try {
    other = parseUpdateManifest(existing ?? '');
  } catch {
    return; // nothing there, or nothing a client could read
  }
  if (other.os !== spec.os || other.arch !== spec.arch) {
    throw new Error(
      `update-artifact: ${manifestPath} is the ${other.os}-${other.arch} feed; build each target into its own --out directory`,
    );
  }
};

export const emitUpdateArtifact = async (
  spec: UpdateArtifactSpec,
  deps: UpdateArtifactDeps = defaultDeps,
): Promise<UpdateArtifactResult> => {
  const artifactName = artifactFileName(toArtifactSpec(spec), 'tar.zst');
  const artifactPath = join(spec.outDir, artifactName);
  const manifestPath = join(spec.outDir, 'update.json');
  assertOwnFeed(manifestPath, spec, deps.readText?.(manifestPath));
  await deps.tarZst(spec.bundlePath, artifactPath);
  const bytes = deps.readBytes(artifactPath);
  const manifest = buildUpdateManifest(spec, bytes);
  const manifestText = serializeUpdateManifest(manifest);
  if (spec.signingKeyPem === undefined) {
    deps.writeText(manifestPath, manifestText);
    return { artifactPath, manifestPath, manifest };
  }
  // Sign before writing so a bad key leaves no unsigned update.json behind.
  const artifactSig = signArtifact(spec.signingKeyPem, bytes);
  const manifestSig = signArtifact(spec.signingKeyPem, new TextEncoder().encode(manifestText));
  // Same detached format the runtime autoUpdater fetches as `<file>.sig`.
  const sigPath = `${artifactPath}.sig`;
  const manifestSigPath = `${manifestPath}.sig`;
  deps.writeText(manifestPath, manifestText);
  deps.writeText(sigPath, `${artifactSig}\n`);
  deps.writeText(manifestSigPath, `${manifestSig}\n`);
  return { artifactPath, manifestPath, manifest, sigPath, manifestSigPath };
};
