import { afterEach, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatch } from '../../../src/cli/index';
import { runKeygen } from '../../../src/cli/keygen';
import { verifyArtifact } from '../../../src/common/signature';
import { captureStdio } from '../../helpers/capture-stdio';

/** The builder is stubbed to a real mini bundle so emitUpdateArtifact runs for real. */
const ARTIFACT = 'demo-stable-windows-x64.tar.zst'; // a Windows target builds on every host

const originalCwd = process.cwd();
let dir: string | undefined;
afterEach(() => {
  process.chdir(originalCwd);
  if (dir !== undefined) {
    rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

const setupProject = (): { root: string; bundle: string } => {
  const root = mkdtempSync(join(tmpdir(), 'bunmaska-update-key-'));
  dir = root;
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  writeFileSync(join(root, 'app.ts'), '');
  const bundle = join(root, 'Demo');
  mkdirSync(bundle);
  writeFileSync(join(bundle, 'payload.txt'), 'update me');
  process.chdir(root);
  return { root, bundle };
};

describe('dispatch build --update signing', () => {
  test('without --update-key it loudly warns the feed is unsigned', async () => {
    const { root, bundle } = setupProject();
    let code = -1;
    const streams = await captureStdio(async () => {
      code = await dispatch(
        {
          kind: 'build',
          entry: 'app.ts',
          options: { target: 'windows', name: 'Demo', update: true },
        },
        { buildWindows: async () => ({ appDir: bundle, exePath: '', zip: '' }) },
      );
    });
    expect(code).toBe(0);
    const stderr = streams.err.join('');
    expect(stderr).toContain('UNSIGNED');
    expect(stderr).toContain('--update-key');
    expect(existsSync(join(root, `${ARTIFACT}.sig`))).toBe(false);
  });

  test('with --update-key it writes a .sig the public key verifies and prints its path', async () => {
    const { root, bundle } = setupProject();
    const keysDir = join(root, 'keys');
    mkdirSync(keysDir);
    runKeygen(keysDir, { out: () => undefined, err: () => undefined });
    let code = -1;
    const streams = await captureStdio(async () => {
      code = await dispatch(
        {
          kind: 'build',
          entry: 'app.ts',
          options: {
            target: 'windows',
            name: 'Demo',
            update: true,
            updateKey: join(keysDir, 'update-signing-key.pem'),
          },
        },
        { buildWindows: async () => ({ appDir: bundle, exePath: '', zip: '' }) },
      );
    });
    expect(code).toBe(0);
    const sigPath = join(root, `${ARTIFACT}.sig`);
    expect(streams.out.join('')).toContain(sigPath);
    expect(streams.out.join('')).toContain(join(root, 'update.json.sig'));
    expect(streams.err.join('')).not.toContain('UNSIGNED');
    const artifact = readFileSync(join(root, ARTIFACT));
    const publicPem = readFileSync(join(keysDir, 'update-public-key.pem'), 'utf8');
    const sig = readFileSync(sigPath, 'utf8').trim();
    expect(verifyArtifact(publicPem, artifact, sig)).toBe(true);
  });
});

describe('dispatch build rejects unusable update options before building', () => {
  test.each([
    ['--update-key without --update', { updateKey: 'update-signing-key.pem' }],
    ['--channel without --update', { channel: 'beta' }],
    ['a public key as --update-key', { update: true, updateKey: 'update-public-key.pem' }],
    ['an RSA key, which no app can verify', { update: true, updateKey: 'rsa.pem' }],
    ['a name the updater could not install', { update: true, name: '100% Focus' }],
  ])('%s', async (_label, options) => {
    const { root } = setupProject();
    runKeygen(root, { out: () => undefined, err: () => undefined });
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 });
    writeFileSync(join(root, 'rsa.pem'), rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    let built = false;
    let code = -1;
    await captureStdio(async () => {
      code = await dispatch(
        {
          kind: 'build',
          entry: 'app.ts',
          options: { target: 'windows', name: 'Demo', ...options },
        },
        {
          buildWindows: async () => {
            built = true;
            return { appDir: root, exePath: '', zip: '' };
          },
        },
      );
    });
    expect(code).toBe(1);
    expect(built).toBe(false);
  });
});

describe('dispatch build --update manifest', () => {
  test("uses the config's updates.channel when --channel is absent, and bakes it", async () => {
    const { root, bundle } = setupProject();
    writeFileSync(
      join(root, 'bunmaska.config.ts'),
      "export default { updates: { channel: 'beta' } };\n",
    );
    let code = -1;
    let baked: string | undefined;
    await captureStdio(async () => {
      code = await dispatch(
        {
          kind: 'build',
          entry: 'app.ts',
          options: { target: 'windows', name: 'Demo', update: true },
        },
        {
          buildWindows: async (opts) => {
            baked = opts.channel;
            return { appDir: bundle, exePath: '', zip: '' };
          },
        },
      );
    });
    expect(code).toBe(0);
    const manifest = JSON.parse(readFileSync(join(root, 'update.json'), 'utf8'));
    expect(manifest.channel).toBe('beta');
    expect(baked).toBe('beta');
  });

  test('a Windows feed is labelled x64 whatever the host arch', async () => {
    const { root, bundle } = setupProject();
    let code = -1;
    await captureStdio(async () => {
      code = await dispatch(
        {
          kind: 'build',
          entry: 'app.ts',
          options: { target: 'windows', name: 'Demo', update: true },
        },
        { buildWindows: async () => ({ appDir: bundle, exePath: '', zip: '' }) },
      );
    });
    expect(code).toBe(0);
    const manifest = JSON.parse(readFileSync(join(root, 'update.json'), 'utf8'));
    expect(manifest.arch).toBe('x64');
    expect(existsSync(join(root, 'demo-stable-windows-x64.tar.zst'))).toBe(true);
  });
});
