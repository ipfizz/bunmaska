import type { MessageBoxSpec } from '../services';
import { wstr } from './win32';
import { loadUser32 } from './win32-ffi';

// MessageBoxW button sets + icons.
const MB_OK = 0x0;
const MB_OKCANCEL = 0x1;
const MB_YESNOCANCEL = 0x3;
const MB_YESNO = 0x4;
const MB_ICONERROR = 0x10;
const MB_ICONQUESTION = 0x20;
const MB_ICONWARNING = 0x30;
const MB_ICONINFORMATION = 0x40;
/** Ownerless, the box disables every window of this thread instead (S10-07). */
const MB_TASKMODAL = 0x2000;
// MessageBoxW return ids.
const IDOK = 1;
const IDYES = 6;
const IDNO = 7;

const isCancelLabel = (label: string | undefined): boolean =>
  label !== undefined && ['cancel', 'no'].includes(label.toLowerCase());

/**
 * The `MessageBoxW` set and the app button behind each native one, in native order. Labels are
 * fixed, so 2 buttons get OK/Cancel only when Esc has a real target (the second button or a
 * cancel label); otherwise Yes/No keeps their order and Esc does nothing. Pure.
 */
// ponytail: labels stay OK/Yes/No/Cancel and a 4th+ button is unreachable; TaskDialogIndirect lifts both
export const messageBoxLayout = (
  spec: Pick<MessageBoxSpec, 'buttons' | 'cancelId'>,
): { readonly set: number; readonly order: readonly number[] } => {
  const { buttons, cancelId } = spec;
  const [first = 0, second = 0] = buttons
    .map((_, index) => index)
    .filter((index) => index !== cancelId);
  if (buttons.length <= 1) {
    return { set: MB_OK, order: [0] };
  }
  if (buttons.length === 2) {
    return cancelId === 1 || isCancelLabel(buttons[cancelId])
      ? { set: MB_OKCANCEL, order: [first, cancelId] }
      : { set: MB_YESNO, order: [0, 1] };
  }
  return { set: MB_YESNOCANCEL, order: [first, second, cancelId] };
};

const ICON_FLAGS: Readonly<Record<string, number>> = {
  error: MB_ICONERROR,
  question: MB_ICONQUESTION,
  warning: MB_ICONWARNING,
  info: MB_ICONINFORMATION,
};

/** The `uType`; Return defaults to the first app button, as Electron's TaskDialog does. Pure. */
export const messageBoxUType = (spec: MessageBoxSpec): number => {
  const { set, order } = messageBoxLayout(spec);
  const position = Math.max(order.indexOf(spec.defaultId >= 0 ? spec.defaultId : 0), 0);
  return set | (position << 8) | (ICON_FLAGS[spec.type ?? 'none'] ?? 0); // MB_DEFBUTTON1..3
};

/** The app button for a `MessageBoxW` id; IDCANCEL (Esc, the close box) or a failed call is `cancelId`. Pure. */
export const messageBoxResponse = (spec: MessageBoxSpec, id: number): number => {
  const { order } = messageBoxLayout(spec);
  const position = id === IDOK || id === IDYES ? 0 : id === IDNO ? 1 : -1;
  return order[position] ?? spec.cancelId;
};

/** Blocks in MessageBoxW's own modal loop, modal to `owner`, and returns the app button's index. */
export const showMessageBox = (spec: MessageBoxSpec, owner: bigint): number => {
  const text = spec.detail.length > 0 ? `${spec.message}\n\n${spec.detail}` : spec.message;
  const modality = owner === 0n ? MB_TASKMODAL : 0;
  const id = loadUser32().symbols.MessageBoxW(
    owner,
    wstr(text),
    wstr(spec.title ?? ''),
    messageBoxUType(spec) | modality,
  );
  return messageBoxResponse(spec, id);
};
