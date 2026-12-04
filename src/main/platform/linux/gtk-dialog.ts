import { type Pointer, ptr } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import type { DialogBackend, MessageBoxSpec } from '../services';
import { cstr } from '../cstr';
import { runAsyncReady, runReadyBlocking } from './gasync';
import { loadGioFFI } from './gio-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { loadGtkDialogFFI } from './gtk-dialog-ffi';
import { openDialogRun, saveDialogRun } from './gtk-file-dialog';

// GtkAlertDialog (GTK 4.10+) and the dialog backend. Callback lifetime rules live in gasync.ts.

/**
 * The NULL-terminated `const char* const*` for `gtk_alert_dialog_set_buttons`. Keep `array`
 * AND `buffers` referenced until that call returns: Bun may GC a buffer whose `ptr()` was taken.
 */
export type ButtonsArray = {
  readonly array: BigUint64Array;
  readonly buffers: ReadonlyArray<Uint8Array>;
};

export const buildButtonsArray = (labels: ReadonlyArray<string>): ButtonsArray => {
  const buffers = labels.map((label) => cstr(label));
  const array = new BigUint64Array(buffers.length + 1);
  for (let i = 0; i < buffers.length; i += 1) {
    array[i] = BigInt(ptr(buffers[i] as Uint8Array));
  }
  array[buffers.length] = 0n;
  return { array, buffers };
};

/** A negative `choose_finish` index (Escape or an error) is the `cancelId` response. */
export const mapChooseResult = (index: number, cancelId: number): number =>
  index >= 0 ? index : cancelId;

export type SettleChooseArgs = {
  readonly result: Pointer;
  readonly cancelId: number;
  /** Calls `gtk_alert_dialog_choose_finish`. */
  readonly finish: (result: Pointer) => number;
};

/** The message-box response; a throwing `finish` counts as a dismissal. */
export const settleChoose = (args: SettleChooseArgs): number => {
  let index: number;
  try {
    index = args.finish(args.result);
  } catch {
    index = -1;
  }
  return mapChooseResult(index, args.cancelId);
};

/** One dialog: `start` shows it, `settle` reads the answer in its ready callback, `dispose` unrefs it. */
export type DialogRun<T> = {
  readonly start: (callbackPtr: Pointer) => void;
  readonly settle: (result: Pointer) => T;
  readonly dispose: () => void;
};

const showAsync = <T>(run: DialogRun<T>): Promise<T> =>
  runAsyncReady(run.start, run.settle).finally(run.dispose);

const showBlocking = <T>(run: DialogRun<T>): T => {
  try {
    return runReadyBlocking(run.start, run.settle);
  } finally {
    run.dispose();
  }
};

const messageBoxRun = (spec: MessageBoxSpec): DialogRun<number> => {
  const gtk = loadGtkDialogFFI();
  const gobject = loadGObjectFFI();
  const dialog = gobject.symbols.g_object_new(
    gtk.symbols.gtk_alert_dialog_get_type(),
    null,
    null,
    null,
  );
  if (dialog === null) {
    throw new FFIError('g_object_new(GtkAlertDialog) returned null');
  }
  gtk.symbols.gtk_alert_dialog_set_message(dialog, cstr(spec.message));
  gtk.symbols.gtk_alert_dialog_set_detail(dialog, cstr(spec.detail));
  gtk.symbols.gtk_alert_dialog_set_modal(dialog, 1);
  const labels = spec.buttons.length > 0 ? spec.buttons : ['OK'];
  // set_buttons copies the labels, so the buffers need only outlive this synchronous call.
  const buttons = buildButtonsArray(labels);
  gtk.symbols.gtk_alert_dialog_set_buttons(dialog, ptr(buttons.array.buffer));
  // Unset, Return does nothing (Electron on Linux too); GLib warns on an index below -1.
  const inRange = (index: number): boolean => index >= 0 && index < labels.length;
  if (inRange(spec.defaultId)) {
    gtk.symbols.gtk_alert_dialog_set_default_button(dialog, spec.defaultId);
  }
  if (inRange(spec.cancelId)) {
    gtk.symbols.gtk_alert_dialog_set_cancel_button(dialog, spec.cancelId);
  }
  // A cancelled cancellable closes the box, and choose_finish then reads as Escape.
  const gio = loadGioFFI().symbols;
  const cancellable = spec.signal === undefined ? null : gio.g_cancellable_new();
  const abort = (): void => {
    if (cancellable !== null) {
      gio.g_cancellable_cancel(cancellable);
    }
  };
  spec.signal?.addEventListener('abort', abort, { once: true });
  return {
    start: (cbPtr) => gtk.symbols.gtk_alert_dialog_choose(dialog, null, cancellable, cbPtr, null),
    settle: (result) =>
      settleChoose({
        result,
        cancelId: spec.cancelId,
        finish: (r) => gtk.symbols.gtk_alert_dialog_choose_finish(dialog, r, null),
      }),
    dispose: () => {
      spec.signal?.removeEventListener('abort', abort);
      if (cancellable !== null) {
        gobject.symbols.g_object_unref(cancellable);
      }
      gobject.symbols.g_object_unref(dialog);
    },
  };
};

export const linuxDialogBackend: DialogBackend = {
  // GtkAlertDialog can show no checkbox, so it keeps the state the app passed in.
  showMessageBox: (spec) =>
    showAsync(messageBoxRun(spec)).then((response) => ({
      response,
      checkboxChecked: spec.checkboxChecked === true,
    })),
  showOpenDialog: (spec) => showAsync(openDialogRun(spec)),
  showSaveDialog: (spec) => showAsync(saveDialogRun(spec)),
  showMessageBoxSync: (spec) => showBlocking(messageBoxRun(spec)),
  showOpenDialogSync: (spec) => showBlocking(openDialogRun(spec)),
  showSaveDialogSync: (spec) => showBlocking(saveDialogRun(spec)),
};
