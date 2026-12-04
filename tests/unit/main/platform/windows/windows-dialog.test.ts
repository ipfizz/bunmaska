import { describe, expect, test } from 'bun:test';
import { type Pointer, read } from 'bun:ffi';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FFIError } from '../../../../../src/common/errors';
import { openDialogSpec } from '../../../../../src/main/api/dialog-options';
import {
  buildFileFilter,
  type FileDialogRequest,
  initialDirectory,
  openDialogFlags,
  openFileName,
  parseSelectedPaths,
  readFileDialogResult,
  runFileDialog,
} from '../../../../../src/main/platform/windows/windows-dialog';

/** A UTF-16LE `lpstrFile` buffer holding `text`, zero-padded to `wchars`. */
const fileBuffer = (text: string, wchars: number): Uint8Array => {
  const buffer = new Uint8Array(wchars * 2);
  for (let i = 0; i < text.length; i += 1) {
    buffer[i * 2] = text.charCodeAt(i) & 0xff;
    buffer[i * 2 + 1] = text.charCodeAt(i) >> 8;
  }
  return buffer;
};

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
    expect(readFileDialogResult(buffer, false)).toEqual(['C:\\docs\\a.txt']);
  });

  test('a multi-select result reads the directory and names up to the double NUL', () => {
    const buffer = fileBuffer('C:\\docs\0a.txt\0b.png\0', 64);
    expect(readFileDialogResult(buffer, true)).toEqual([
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

describe('openFileName', () => {
  const request: FileDialogRequest = {
    owner: 0x1234n,
    flags: 0,
    title: 'Export report',
    extensions: ['json', 'csv'],
    defaultName: 'report',
    initialDir: '',
  };

  /** The wide string an `OPENFILENAMEW` pointer field at `offset` points to. */
  const stringAt = (ofn: Uint8Array, offset: number): string => {
    const address = Number(new DataView(ofn.buffer).getBigUint64(offset, true)) as Pointer;
    let text = '';
    for (let at = 0; read.u16(address, at) !== 0; at += 2) {
      text += String.fromCharCode(read.u16(address, at));
    }
    return text;
  };

  test('names the first extension as lpstrDefExt (offset 104), so a typed name gets it', () => {
    const dialog = openFileName(request);
    expect(stringAt(dialog.ofn, 104)).toBe('json');
    expect(stringAt(dialog.ofn, 48)).toBe('report');
    expect(dialog.keepAlive.length).toBeGreaterThan(0);
  });

  test("shows Electron's title as lpstrTitle (offset 88)", () => {
    const dialog = openFileName(request);
    expect(stringAt(dialog.ofn, 88)).toBe('Export report');
    expect(dialog.keepAlive.length).toBeGreaterThan(0);
  });

  test('puts the owner window at hwndOwner (offset 8), which the dialog disables while open', () => {
    const { ofn } = openFileName(request);
    expect(new DataView(ofn.buffer).getBigUint64(8, true)).toBe(0x1234n);
  });

  test('gives a multi-select dialog room for thousands of names, not 32K characters', () => {
    const { ofn } = openFileName({ ...request, flags: 0x200 }); // OFN_ALLOWMULTISELECT
    expect(new DataView(ofn.buffer).getUint32(56, true)).toBeGreaterThanOrEqual(1 << 20);
  });
});

describe('openDialogFlags', () => {
  const OFN_FILEMUSTEXIST = 0x1000;
  const OFN_CREATEPROMPT = 0x2000;

  test('promptToCreate asks before taking a name that does not exist, instead of refusing it', () => {
    const flags = openDialogFlags(openDialogSpec({ properties: ['openFile', 'promptToCreate'] }));
    expect(flags & (OFN_FILEMUSTEXIST | OFN_CREATEPROMPT)).toBe(OFN_CREATEPROMPT);
    const plain = openDialogFlags(openDialogSpec({ properties: ['openFile'] }));
    expect(plain & (OFN_FILEMUSTEXIST | OFN_CREATEPROMPT)).toBe(OFN_FILEMUSTEXIST);
  });
});

describe('runFileDialog', () => {
  const request: FileDialogRequest = {
    owner: 0n,
    flags: 0,
    title: '',
    extensions: [],
    defaultName: '',
    initialDir: '',
  };

  test('a FALSE return is a cancel only when CommDlgExtendedError reports no error', () => {
    expect(
      runFileDialog(
        () => 0,
        request,
        () => 0,
      ),
    ).toEqual([]);
  });

  test('a FALSE return with an error code (a too-small buffer) throws instead of a cancel', () => {
    const FNERR_BUFFERTOOSMALL = 0x3003;
    expect(() =>
      runFileDialog(
        () => 0,
        request,
        () => FNERR_BUFFERTOOSMALL,
      ),
    ).toThrow(FFIError);
  });
});
