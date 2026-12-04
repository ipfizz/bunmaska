import { describe, expect, test } from 'bun:test';
import { defaultCancelId } from '../../../../../src/main/api/dialog-options';
import type { MessageBoxSpec } from '../../../../../src/main/platform/services';
import {
  messageBoxResponse,
  messageBoxUType,
} from '../../../../../src/main/platform/windows/windows-message-box';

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
