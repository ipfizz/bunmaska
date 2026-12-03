import { describe, expect, test } from 'bun:test';
import { ptr } from 'bun:ffi';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildFileFilter,
  initialDirectory,
  messageBoxResponse,
  messageBoxUType,
  parseSelectedPaths,
  readFileDialogResult,
} from '../../../../../src/main/platform/windows/windows-dialog';
import { defaultCancelId } from '../../../../../src/main/api/dialog-options';
import type { MessageBoxSpec } from '../../../../../src/main/platform/services';

/**
 * Pure option→native mapping for the Windows dialog backend. The dialogs
 * themselves are modal (untestable on CI, like macOS `runModal`); these cover the
 * `MessageBoxW` button-set/icon/response mapping, the `OPENFILENAMEW` filter
 * string, and multi-select result parsing.
 */
const MB_OK = 0x0;
const MB_OKCANCEL = 0x1;
const MB_YESNO = 0x4;
const MB_YESNOCANCEL = 0x3;
const MB_ICONERROR = 0x10;
const MB_ICONWARNING = 0x30;
const MB_ICONINFORMATION = 0x40;
const MB_DEFBUTTON2 = 0x100;
const MB_DEFBUTTON3 = 0x200;
const IDOK = 1;
const IDCANCEL = 2;
const IDYES = 6;
const IDNO = 7;

/** A UTF-16LE `lpstrFile` buffer holding `text`, zero-padded to `wchars`. */
const fileBuffer = (text: string, wchars: number): Uint8Array => {
  const buffer = new Uint8Array(wchars * 2);
  for (let i = 0; i < text.length; i += 1) {
    buffer[i * 2] = text.charCodeAt(i) & 0xff;
    buffer[i * 2 + 1] = text.charCodeAt(i) >> 8;
  }
  return buffer;
};

/** The spec api/dialog.ts hands the backend: Electron's default ids unless given. */
const spec = (
  buttons: string[],
  { type, defaultId = -1, cancelId }: Partial<MessageBoxSpec> = {},
): MessageBoxSpec => ({
  message: 'm',
  detail: 'd',
  buttons,
  defaultId,
  cancelId: cancelId ?? defaultCancelId(buttons, defaultId),
  ...(type !== undefined ? { type } : {}),
});

describe('messageBoxUType', () => {
  test('button count and a cancel label pick the MessageBoxW set', () => {
    const set = (buttons: string[]): number => messageBoxUType(spec(buttons)) & 0xf;
    expect(set(['OK'])).toBe(MB_OK);
    expect(set(['Save', 'Cancel'])).toBe(MB_OKCANCEL);
    expect(set(['Save', 'Discard'])).toBe(MB_YESNO);
    expect(set(['Yes', 'No', 'Cancel'])).toBe(MB_YESNOCANCEL);
    expect(set(['a', 'b', 'c', 'd'])).toBe(MB_YESNOCANCEL);
  });

  test('severity adds the icon flag', () => {
    expect(messageBoxUType(spec(['OK'], { type: 'error' }))).toBe(MB_OK | MB_ICONERROR);
    expect(messageBoxUType(spec(['OK'], { type: 'warning' }))).toBe(MB_OK | MB_ICONWARNING);
    expect(messageBoxUType(spec(['OK'], { type: 'info' }))).toBe(MB_OK | MB_ICONINFORMATION);
    expect(messageBoxUType(spec(['OK'], { type: 'none' }))).toBe(MB_OK);
  });

  test('defaultId makes its native button the Return default', () => {
    const discard = spec(['Discard changes', 'Keep editing'], { defaultId: 1, cancelId: 1 });
    expect(messageBoxUType(discard)).toBe(MB_OKCANCEL | MB_DEFBUTTON2);
    expect(messageBoxUType(spec(['Save', "Don't Save", 'Cancel'], { defaultId: 2 }))).toBe(
      MB_YESNOCANCEL | MB_DEFBUTTON3,
    );
  });

  test('without a defaultId, Return stays on the first button even when native Cancel is second', () => {
    expect(messageBoxUType(spec(['Cancel', 'Delete']))).toBe(MB_OKCANCEL | MB_DEFBUTTON2);
  });
});

describe('messageBoxResponse', () => {
  test('single OK is always index 0', () => {
    expect(messageBoxResponse(spec(['OK']), IDOK)).toBe(0);
  });

  test('native Cancel (and Esc) resolves to the cancel label, never the other button', () => {
    expect(messageBoxResponse(spec(['Cancel', 'Delete']), IDCANCEL)).toBe(0);
    expect(messageBoxResponse(spec(['Cancel', 'Delete']), IDOK)).toBe(1);
    expect(messageBoxResponse(spec(['OK', 'Cancel']), IDOK)).toBe(0);
    expect(messageBoxResponse(spec(['OK', 'Cancel']), IDCANCEL)).toBe(1);
  });

  test('two buttons without a cancel label map Yes/No to 0/1', () => {
    expect(messageBoxResponse(spec(['Save', 'Discard']), IDYES)).toBe(0);
    expect(messageBoxResponse(spec(['Save', 'Discard']), IDNO)).toBe(1);
  });

  test('an explicit cancelId gets the native Cancel, so Esc answers it', () => {
    const discard = spec(['Discard changes', 'Keep editing'], { defaultId: 1, cancelId: 1 });
    expect(messageBoxResponse(discard, IDCANCEL)).toBe(1);
    expect(messageBoxResponse(discard, IDOK)).toBe(0);
  });

  test('three buttons map Cancel to the cancel label and Yes/No to the rest in order', () => {
    const buttons = spec(['Cancel', 'Yes, please', 'No, thanks']);
    expect(messageBoxResponse(buttons, IDCANCEL)).toBe(0);
    expect(messageBoxResponse(buttons, IDYES)).toBe(1);
    expect(messageBoxResponse(buttons, IDNO)).toBe(2);
    expect(messageBoxResponse(spec(['Save', "Don't Save", 'Cancel']), IDCANCEL)).toBe(2);
    expect(messageBoxResponse(spec(['Save', "Don't Save", 'Cancel']), IDNO)).toBe(1);
  });

  test('without a cancel label, Cancel resolves to 0 like Electron', () => {
    expect(messageBoxResponse(spec(['a', 'b', 'c']), IDCANCEL)).toBe(0);
    expect(messageBoxResponse(spec(['a', 'b', 'c']), IDYES)).toBe(1);
  });

  test('a failed call answers the cancelId', () => {
    expect(messageBoxResponse(spec(['Save', 'Discard'], { cancelId: 1 }), 0)).toBe(1);
  });
});

describe('buildFileFilter', () => {
  test('empty extensions → All Files only', () => {
    expect(buildFileFilter([])).toBe('All Files (*.*)\0*.*\0');
  });

  test('extensions → a Files pattern then All Files', () => {
    expect(buildFileFilter(['png', 'jpg'])).toBe(
      'Files (*.png;*.jpg)\0*.png;*.jpg\0All Files (*.*)\0*.*\0',
    );
  });

  test('the segments split cleanly on NUL into display/pattern pairs', () => {
    const parts = buildFileFilter(['txt'])
      .split('\0')
      .filter((p) => p.length > 0);
    expect(parts).toEqual(['Files (*.txt)', '*.txt', 'All Files (*.*)', '*.*']);
  });
});

describe('parseSelectedPaths', () => {
  test('a single segment is one selected file', () => {
    expect(parseSelectedPaths('C:\\docs\\a.txt')).toEqual(['C:\\docs\\a.txt']);
  });

  test('multiple segments are directory + names joined into full paths', () => {
    expect(parseSelectedPaths('C:\\docs\0a.txt\0b.png')).toEqual([
      join('C:\\docs', 'a.txt'),
      join('C:\\docs', 'b.png'),
    ]);
  });

  test('empty input is no selection', () => {
    expect(parseSelectedPaths('')).toEqual([]);
  });
});

describe('readFileDialogResult', () => {
  test('a single-select result stops at the first NUL, ignoring a longer default name', () => {
    // GetSaveFileNameW overwrote 'C:\\docs\\Untitled Document.txt' with a shorter path.
    const buffer = fileBuffer('C:\\docs\\a.txt\0ed Document.txt\0', 64);
    expect(readFileDialogResult(ptr(buffer), 64, false)).toEqual(['C:\\docs\\a.txt']);
  });

  test('a multi-select result reads the directory and names up to the double NUL', () => {
    const buffer = fileBuffer('C:\\docs\0a.txt\0b.png\0', 64);
    expect(readFileDialogResult(ptr(buffer), 64, true)).toEqual([
      join('C:\\docs', 'a.txt'),
      join('C:\\docs', 'b.png'),
    ]);
  });
});

describe('initialDirectory', () => {
  test('a folder opens as itself, a file at its parent, and no path at the system default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunmaska-dialog-'));
    try {
      const file = join(dir, 'notes.txt');
      writeFileSync(file, '');
      expect(initialDirectory(dir)).toBe(dir);
      expect(initialDirectory(file)).toBe(dir);
      expect(initialDirectory('')).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
