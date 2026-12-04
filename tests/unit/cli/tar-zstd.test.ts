import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tarZstd } from '../../../src/cli/tar-zstd';
import { currentPlatform } from '../../../src/common/platform';

/** Member names and pax keys of an uncompressed tar. */
const tarContents = (tar: Uint8Array): { names: string[]; paxKeys: string[] } => {
  const text = (from: number, to: number): string =>
    new TextDecoder().decode(tar.subarray(from, to)).replace(/\0.*$/s, '');
  const names: string[] = [];
  const paxKeys: string[] = [];
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const size = Number.parseInt(text(at + 124, at + 136), 8);
    names.push(text(at, at + 100));
    if (text(at + 156, at + 157) === 'x') {
      paxKeys.push(
        ...[...text(at + 512, at + 512 + size).matchAll(/ ([^=\n]+)=/g)].map((m) => m[1] ?? ''),
      );
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return { names, paxKeys };
};

describe('tarZstd', () => {
  test('packs no AppleDouble twin or extended attribute of a file that carries metadata', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunmaska-tar-zstd-'));
    mkdirSync(join(dir, 'App'));
    writeFileSync(join(dir, 'App', 'index.html'), '<!doctype html>');
    if (currentPlatform() === 'macos') {
      spawnSync('xattr', [
        '-w',
        'com.example.origin',
        'build-machine',
        join(dir, 'App', 'index.html'),
      ]);
    }
    const { names, paxKeys } = tarContents(Bun.zstdDecompressSync(await tarZstd(dir, 'App')));
    expect(names).toContain('App/index.html');
    expect(names.filter((name) => /(^|\/)\._/.test(name))).toEqual([]);
    expect(paxKeys.filter((key) => key.includes('xattr'))).toEqual([]);
  });
});
