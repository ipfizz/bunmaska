import { CString, type Pointer, ptr } from 'bun:ffi';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { FFIError } from '../../../common/errors';
import type { DialogBackend, MessageBoxSpec, OpenDialogSpec, SaveDialogSpec } from '../services';
import { cstr } from '../cstr';
import { runAsyncReady, runReadyBlocking } from './gasync';
import { loadGioFFI } from './gio-ffi';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { loadGtkDialogFFI } from './gtk-dialog-ffi';

// GtkAlertDialog and GtkFileDialog (GTK 4.10+). Callback lifetime rules live in gasync.ts.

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

export type SettleFilePathArgs = {
  readonly result: Pointer;
  /** Calls `gtk_file_dialog_*_finish`; null on cancel. */
  readonly finish: (result: Pointer) => Pointer | null;
  /** Reads the path out of, and releases, a non-null `GFile*`. */
  readonly readPath: (file: Pointer) => string;
};

/** The chosen path; `''` on cancel or a throwing `finish`. */
export const settleFilePath = (args: SettleFilePathArgs): string => {
  let file: Pointer | null;
  try {
    file = args.finish(args.result);
  } catch {
    return '';
  }
  return file === null ? '' : args.readPath(file);
};

/** Read the local path out of a transfer-full `GFile*`, releasing the file and the `char*`. */
const readGFilePath = (file: Pointer): string => {
  const glib = loadGlibFFI();
  const pathPtr = loadGioFFI().symbols.g_file_get_path(file);
  loadGObjectFFI().symbols.g_object_unref(file);
  if (pathPtr === null) {
    return '';
  }
  const path = new CString(pathPtr).toString();
  glib.symbols.g_free(pathPtr);
  return path;
};

/** One dialog: `start` shows it, `settle` reads the answer in its ready callback, `dispose` unrefs it. */
type DialogRun<T> = {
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
  return {
    start: (cbPtr) => gtk.symbols.gtk_alert_dialog_choose(dialog, null, null, cbPtr, null),
    settle: (result) =>
      settleChoose({
        result,
        cancelId: spec.cancelId,
        finish: (r) => gtk.symbols.gtk_alert_dialog_choose_finish(dialog, r, null),
      }),
    dispose: () => gobject.symbols.g_object_unref(dialog),
  };
};

/** A `*.ext` glob matching any letter case; GTK's add_pattern is case-sensitive off Windows. */
export const extensionPattern = (ext: string): string => {
  const chars = [...ext].map((c) => {
    const lower = c.toLowerCase();
    const upper = c.toUpperCase();
    return lower === upper ? c : `[${lower}${upper}]`;
  });
  return `*.${chars.join('')}`;
};

/** No filter when `extensions` is empty. */
const applyExtensionFilter = (
  gtk: ReturnType<typeof loadGtkDialogFFI>,
  fileDialog: Pointer,
  extensions: ReadonlyArray<string>,
): void => {
  if (extensions.length === 0) {
    return;
  }
  const filter = gtk.symbols.gtk_file_filter_new();
  if (filter === null) {
    return;
  }
  for (const ext of extensions) {
    gtk.symbols.gtk_file_filter_add_pattern(filter, cstr(extensionPattern(ext)));
  }
  gtk.symbols.gtk_file_dialog_set_default_filter(fileDialog, filter);
  loadGObjectFFI().symbols.g_object_unref(filter);
};

/** Read every path out of a transfer-full `GListModel*` of `GFile`, releasing the list. */
const readGFileListPaths = (list: Pointer): string[] => {
  const gio = loadGioFFI().symbols;
  const paths: string[] = [];
  const count = gio.g_list_model_get_n_items(list);
  for (let i = 0; i < count; i += 1) {
    const file = gio.g_list_model_get_item(list, i);
    const path = file === null ? '' : readGFilePath(file);
    if (path !== '') {
      paths.push(path);
    }
  }
  loadGObjectFFI().symbols.g_object_unref(list);
  return paths;
};

/** Open `fileDialog` in `path` when it is a directory, else preselect it as a file in its folder. */
const setInitialPath = (
  gtk: ReturnType<typeof loadGtkDialogFFI>,
  fileDialog: Pointer,
  path: string,
): void => {
  const file = loadGioFFI().symbols.g_file_new_for_path(cstr(path));
  if (file === null) {
    return;
  }
  if (statSync(path, { throwIfNoEntry: false })?.isDirectory() === true) {
    gtk.symbols.gtk_file_dialog_set_initial_folder(fileDialog, file);
  } else {
    gtk.symbols.gtk_file_dialog_set_initial_file(fileDialog, file);
  }
  loadGObjectFFI().symbols.g_object_unref(file);
};

/** The GtkFileDialog entry point; a folder picker wins over files, as Electron does on Linux. */
export const openDialogMethod = (
  spec: Pick<OpenDialogSpec, 'canChooseDirectories' | 'allowsMultipleSelection'>,
): 'open' | 'open_multiple' | 'select_folder' | 'select_multiple_folders' => {
  if (spec.canChooseDirectories) {
    return spec.allowsMultipleSelection ? 'select_multiple_folders' : 'select_folder';
  }
  return spec.allowsMultipleSelection ? 'open_multiple' : 'open';
};

const openDialogRun = (spec: OpenDialogSpec): DialogRun<string[]> => {
  const gtk = loadGtkDialogFFI();
  const fileDialog = gtk.symbols.gtk_file_dialog_new();
  if (fileDialog === null) {
    throw new FFIError('gtk_file_dialog_new() returned null');
  }
  const method = openDialogMethod(spec);
  gtk.symbols.gtk_file_dialog_set_title(fileDialog, cstr('Open'));
  gtk.symbols.gtk_file_dialog_set_modal(fileDialog, 1);
  if (spec.defaultPath.length > 0) {
    setInitialPath(gtk, fileDialog, spec.defaultPath);
  }
  if (!spec.canChooseDirectories) {
    applyExtensionFilter(gtk, fileDialog, spec.extensions);
  }
  return {
    start: (cbPtr) => gtk.symbols[`gtk_file_dialog_${method}`](fileDialog, null, null, cbPtr, null),
    settle: (result) => {
      const finish = (r: Pointer) =>
        gtk.symbols[`gtk_file_dialog_${method}_finish`](fileDialog, r, null);
      if (method === 'open_multiple' || method === 'select_multiple_folders') {
        let list: Pointer | null = null;
        try {
          list = finish(result);
        } catch {
          // A dismissal or GError reads as no selection.
        }
        return list === null ? [] : readGFileListPaths(list);
      }
      const path = settleFilePath({ result, finish, readPath: readGFilePath });
      return path === '' ? [] : [path];
    },
    dispose: () => loadGObjectFFI().symbols.g_object_unref(fileDialog),
  };
};

const saveDialogRun = (spec: SaveDialogSpec): DialogRun<string> => {
  const gtk = loadGtkDialogFFI();
  const fileDialog = gtk.symbols.gtk_file_dialog_new();
  if (fileDialog === null) {
    throw new FFIError('gtk_file_dialog_new() returned null');
  }
  gtk.symbols.gtk_file_dialog_set_title(fileDialog, cstr('Save'));
  gtk.symbols.gtk_file_dialog_set_modal(fileDialog, 1);
  // Electron's defaultPath is an absolute directory, an absolute file or a bare name.
  if (isAbsolute(spec.defaultName)) {
    setInitialPath(gtk, fileDialog, spec.defaultName);
  } else if (spec.defaultName.length > 0) {
    gtk.symbols.gtk_file_dialog_set_initial_name(fileDialog, cstr(spec.defaultName));
  }
  applyExtensionFilter(gtk, fileDialog, spec.extensions);
  return {
    start: (cbPtr) => gtk.symbols.gtk_file_dialog_save(fileDialog, null, null, cbPtr, null),
    settle: (result) =>
      settleFilePath({
        result,
        finish: (r) => gtk.symbols.gtk_file_dialog_save_finish(fileDialog, r, null),
        readPath: readGFilePath,
      }),
    dispose: () => loadGObjectFFI().symbols.g_object_unref(fileDialog),
  };
};

export const linuxDialogBackend: DialogBackend = {
  showMessageBox: (spec) =>
    showAsync(messageBoxRun(spec)).then((response) => ({ response, checkboxChecked: false })),
  showOpenDialog: (spec) => showAsync(openDialogRun(spec)),
  showSaveDialog: (spec) => showAsync(saveDialogRun(spec)),
  showMessageBoxSync: (spec) => showBlocking(messageBoxRun(spec)),
  showOpenDialogSync: (spec) => showBlocking(openDialogRun(spec)),
  showSaveDialogSync: (spec) => showBlocking(saveDialogRun(spec)),
};
