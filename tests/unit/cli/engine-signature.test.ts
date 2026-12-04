import { describe, expect, test } from 'bun:test';
import { RELEASE_ENGINE_PUBKEY, resolveEnginePublicKey } from '../../../src/cli/engine-signature';
import { isEd25519PublicKey } from '../../../src/common/signature';

describe('resolveEnginePublicKey', () => {
  test('a real Ed25519 release key is baked in as the official-feed trust anchor', () => {
    expect(isEd25519PublicKey(RELEASE_ENGINE_PUBKEY)).toBe(true);
  });

  test('a self-hosted config feed key wins over the baked anchor', () => {
    expect(resolveEnginePublicKey({ feedPublicKey: 'CONFIG-KEY' })).toBe('CONFIG-KEY');
  });

  test('falls back to the baked anchor when no self-hosted feed key is set', () => {
    expect(resolveEnginePublicKey({})).toBe(RELEASE_ENGINE_PUBKEY);
    expect(resolveEnginePublicKey({ feedPublicKey: '' })).toBe(RELEASE_ENGINE_PUBKEY);
  });
});
