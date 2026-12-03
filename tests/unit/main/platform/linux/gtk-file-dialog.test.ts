import type { Pointer } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import {
  extensionPattern,
  openDialogMethod,
  settleFilePath,
} from '../../../../../src/main/platform/linux/gtk-file-dialog';

describe('extensionPattern', () => {
  test('matches an extension in any letter case (GTK globs are case-sensitive on Linux)', () => {
    expect(extensionPattern('jpg')).toBe('*.[jJ][pP][gG]');
    expect(extensionPattern('Tar.gz')).toBe('*.[tT][aA][rR].[gG][zZ]');
    expect(extensionPattern('mp4')).toBe('*.[mM][pP]4');
  });
});

describe('settleFilePath (injected finish + reader, no real dialog)', () => {
  test('returns the read path when the injected finish-fn yields a non-null GFile*', () => {
    const fakeFile = 42 as unknown as Pointer;
    const path = settleFilePath({
      result: 0 as unknown as Pointer,
      finish: () => fakeFile,
      readPath: (file) => {
        expect(file).toBe(fakeFile);
        return '/home/user/notes.md';
      },
    });
    expect(path).toBe('/home/user/notes.md');
  });

  test('returns empty string when the injected finish-fn yields null (cancel)', () => {
    const path = settleFilePath({
      result: 0 as unknown as Pointer,
      finish: () => null,
      readPath: () => {
        throw new Error('readPath must not be called on cancel');
      },
    });
    expect(path).toBe('');
  });

  test('returns empty string when finish throws (GError / dismissal)', () => {
    const path = settleFilePath({
      result: 0 as unknown as Pointer,
      finish: () => {
        throw new Error('dismissed');
      },
      readPath: () => '/should/not/return',
    });
    expect(path).toBe('');
  });
});

describe('openDialogMethod', () => {
  test('maps openDirectory and multiSelections to the GtkFileDialog entry point', () => {
    const spec = (canChooseDirectories: boolean, allowsMultipleSelection: boolean) => ({
      canChooseFiles: true,
      canChooseDirectories,
      allowsMultipleSelection,
    });
    expect(openDialogMethod(spec(false, false))).toBe('open');
    expect(openDialogMethod(spec(false, true))).toBe('open_multiple');
    expect(openDialogMethod(spec(true, false))).toBe('select_folder');
    expect(openDialogMethod(spec(true, true))).toBe('select_multiple_folders');
  });
});
