import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { currentPlatform } from '../../../../src/common/platform';
import { setShellBackendForTesting, shell } from '../../../../src/main/api/shell';
import type { ShellBackend } from '../../../../src/main/platform/services';

let calls: string[];
let openExternalResult = true;
let openPathResult = true;

beforeEach(() => {
  calls = [];
  openExternalResult = true;
  openPathResult = true;
  const fake: ShellBackend = {
    openExternal: (url) => {
      calls.push(`openExternal:${url}`);
      return openExternalResult;
    },
    openPath: (path) => {
      calls.push(`openPath:${path}`);
      return openPathResult;
    },
    showItemInFolder: (path) => {
      calls.push(`showItemInFolder:${path}`);
    },
    beep: () => {
      calls.push('beep');
    },
  };
  setShellBackendForTesting(fake);
});

afterEach(() => {
  setShellBackendForTesting(undefined);
});

describe('shell.openExternal', () => {
  test('forwards the URL and resolves with the backend result', async () => {
    expect(await shell.openExternal('https://example.com/')).toBe(true);
    expect(calls).toEqual(['openExternal:https://example.com/']);
  });

  test('hands the OS the encoded URL, which macOS 13 needs for spaces and non-ASCII', async () => {
    await shell.openExternal('mailto:support@app.com?subject=Feedback for MyApp');
    await shell.openExternal('https://de.wikipedia.org/wiki/Größe');
    expect(calls).toEqual([
      'openExternal:mailto:support@app.com?subject=Feedback%20for%20MyApp',
      'openExternal:https://de.wikipedia.org/wiki/Gr%C3%B6%C3%9Fe',
    ]);
  });

  test('resolves false for a path or program name without reaching the backend', async () => {
    for (const notAUrl of ['calc', 'C:\\Users\\x\\payload.exe', 'c:/x.exe', '/etc/passwd']) {
      expect(await shell.openExternal(notAUrl)).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  test('resolves false when the backend reports failure', async () => {
    openExternalResult = false;
    expect(await shell.openExternal('bad:')).toBe(false);
  });
});

describe('shell.openExternal with a file: URL (a page can hand it its own URL)', () => {
  let dir: string;
  const fileUrl = (name: string): string => pathToFileURL(join(dir, name)).href;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-shell-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('opens a local folder or document, as in Electron', async () => {
    writeFileSync(join(dir, 'notes.txt'), 'x');
    expect(await shell.openExternal(pathToFileURL(dir).href)).toBe(true);
    expect(await shell.openExternal(fileUrl('notes.txt'))).toBe(true);
    expect(calls).toHaveLength(2);
  });

  test('refuses a program, script, app bundle, installer or shortcut by its type', async () => {
    for (const name of ['setup.exe', 'run.BAT', 'x.lnk', 'go.command', 'a.desktop', 'i.msi']) {
      writeFileSync(join(dir, name), 'x');
      expect(await shell.openExternal(fileUrl(name))).toBe(false);
    }
    mkdirSync(join(dir, 'Calculator.app'));
    expect(await shell.openExternal(fileUrl('Calculator.app'))).toBe(false);
    expect(calls).toEqual([]);
  });

  test.skipIf(currentPlatform() === 'windows')(
    'refuses an executable file, also behind a harmless-looking link',
    async () => {
      writeFileSync(join(dir, 'tool'), '#!/bin/sh\n');
      chmodSync(join(dir, 'tool'), 0o755);
      symlinkSync(join(dir, 'tool'), join(dir, 'invoice.pdf'));
      expect(await shell.openExternal(fileUrl('tool'))).toBe(false);
      expect(await shell.openExternal(fileUrl('invoice.pdf'))).toBe(false);
      expect(calls).toEqual([]);
    },
  );

  test('refuses another host (a UNC share) and a path that does not exist', async () => {
    for (const url of ['file://attacker.example/share/readme.txt', fileUrl('missing.txt')]) {
      expect(await shell.openExternal(url)).toBe(false);
    }
    expect(calls).toEqual([]);
  });
});

describe('shell.openPath', () => {
  test('resolves empty string on success', async () => {
    expect(await shell.openPath('/tmp/x')).toBe('');
  });

  test('resolves an error string on failure', async () => {
    openPathResult = false;
    expect(await shell.openPath('/nope')).toBe('Failed to open path: /nope');
  });
});
