import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_SHARED_KEY } from '../../../../../src/main/platform/services';
import {
  keyFileName,
  readSealedKey,
  writeSealedKey,
} from '../../../../../src/main/platform/windows/windows-safe-storage';

const identity = (bytes: Uint8Array): Uint8Array => bytes;

test('every app name gets its own key file, apart from the one alpha builds shared', () => {
  const names = [
    'MyApp',
    'My App',
    'My_App',
    'My  App',
    '日記',
    'メモ',
    'x'.repeat(80),
    'x'.repeat(81),
  ];
  const files = [keyFileName(LEGACY_SHARED_KEY), ...names.map(keyFileName)];
  expect(files[0]).toBe('safestorage.key');
  expect(new Set(files).size).toBe(files.length);
});

describe('sealed key files', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a missing key file reads as null, and a written one reads back', () => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-key-'));
    const path = join(dir, 'home', 'safestorage.app.key');
    expect(readSealedKey(path, identity)).toBeNull();
    writeSealedKey(path, Buffer.alloc(32, 1));
    expect(readSealedKey(path, identity)).toEqual(Buffer.alloc(32, 1));
  });

  test('a key file that cannot be read throws instead of reading as missing', () => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-key-'));
    expect(() => readSealedKey(dir ?? '', identity)).toThrow(); // a directory, not a file
  });

  test('never replaces a key a concurrent first run published, and leaves no temp file', () => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-key-'));
    const path = join(dir, 'safestorage.app.key');
    const winner = Buffer.alloc(32, 7);
    writeFileSync(path, winner);
    writeSealedKey(path, Buffer.alloc(32, 9));
    expect(readFileSync(path)).toEqual(winner);
    expect(readdirSync(dir)).toEqual(['safestorage.app.key']);
  });
});
