import { describe, expect, test } from 'bun:test';
import { notarizeApp, notarizeAuthFromEnv } from '../../../src/cli/notarize';
import { settled } from '../../helpers/settled';

const PROFILE = { keychainProfile: 'bunmaska-notary' };

describe('notarizeApp', () => {
  test('runs ditto, then notarytool submit --wait on the ZIP, then staples the app', async () => {
    const calls: string[][] = [];
    await notarizeApp('/out/My App.app', PROFILE, async (_label, argv) => {
      calls.push(argv);
    });
    expect(calls).toEqual([
      ['ditto', '-c', '-k', '--keepParent', '/out/My App.app', '/out/My App.app.zip'],
      [
        'xcrun',
        'notarytool',
        'submit',
        '/out/My App.app.zip',
        '--keychain-profile',
        'bunmaska-notary',
        '--wait',
      ],
      ['xcrun', 'stapler', 'staple', '/out/My App.app'],
    ]);
  });

  test('signs in with an App Store Connect API key, a file path rather than a secret', async () => {
    const calls: string[][] = [];
    const auth = { key: '/keys/AuthKey_ABC.p8', keyId: 'ABC', issuer: 'uuid-1' };
    await notarizeApp('/out/A.app', auth, async (_label, argv) => {
      calls.push(argv);
    });
    expect(calls[1]).toEqual([
      'xcrun',
      'notarytool',
      'submit',
      '/out/A.app.zip',
      '--key',
      '/keys/AuthKey_ABC.p8',
      '--key-id',
      'ABC',
      '--issuer',
      'uuid-1',
      '--wait',
    ]);
  });

  test('a failed submission propagates and never staples', async () => {
    const labels: string[] = [];
    const failing = async (label: string, _argv: string[]): Promise<void> => {
      labels.push(label);
      if (label === 'notarytool') {
        throw new Error('Invalid credentials');
      }
    };
    expect(await settled(notarizeApp('/out/My App.app', PROFILE, failing))).toThrow(
      /Invalid credentials/,
    );
    expect(labels).toEqual(['ditto', 'notarytool']);
  });
});

describe('notarizeAuthFromEnv', () => {
  test('prefers a keychain profile, else takes an API key with its id', () => {
    expect(
      notarizeAuthFromEnv({ BUNMASKA_NOTARIZE_PROFILE: 'p', BUNMASKA_NOTARIZE_KEY: 'k.p8' }),
    ).toEqual({ keychainProfile: 'p' });
    expect(
      notarizeAuthFromEnv({ BUNMASKA_NOTARIZE_KEY: 'k.p8', BUNMASKA_NOTARIZE_KEY_ID: 'ID' }),
    ).toEqual({ key: 'k.p8', keyId: 'ID' });
  });

  test('has nothing for a password, which notarytool would show on its command line', () => {
    expect(
      notarizeAuthFromEnv({
        APPLE_ID: 'a@example.com',
        TEAM_ID: 'T',
        BUNMASKA_NOTARIZE_PASSWORD: 'secret',
      }),
    ).toBeUndefined();
  });
});
