import { CString, type Pointer } from 'bun:ffi';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { FFIError } from '../../../common/errors';
import type { OpenDialogSpec, SaveDialogSpec } from '../services';
import { cstr } from '../cstr';
import { loadGioFFI } from './gio-ffi';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import type { DialogRun } from './gtk-dialog';
import { loadGtkDialogFFI } from './gtk-dialog-ffi';

// GtkFileDialog (GTK 4.10+): the open and save dialogs.

type PanelLabels = Pick<OpenDialogSpec, 'title' | 'buttonLabel'>;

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

/** Whether `path` is a folder; one it may not stat (EACCES, ESTALE) reads as a file path. */
export const isFolder = (path: string): boolean => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
};

/** Open `fileDialog` in `path` when it is a directory, else preselect it as a file in its folder. */
const setInitialPath = (
  gtk: ReturnType<typeof loadGtkDialogFFI>,
  fileDialog: Pointer,
  path: string,
): void => {
  const folder = isFolder(path);
  const file = loadGioFFI().symbols.g_file_new_for_path(cstr(path));
  if (file === null) {
    return;
  }
  if (folder) {
    gtk.symbols.gtk_file_dialog_set_initial_folder(fileDialog, file);
  } else {
    gtk.symbols.gtk_file_dialog_set_initial_file(fileDialog, file);
  }
  loadGObjectFFI().symbols.g_object_unref(file);
};

/** Electron's `title` and `buttonLabel`; without them GTK keeps its own translated words. */
const applyPanelLabels = (
  gtk: ReturnType<typeof loadGtkDialogFFI>,
  fileDialog: Pointer,
  spec: PanelLabels,
): void => {
  if (spec.title) {
    gtk.symbols.gtk_file_dialog_set_title(fileDialog, cstr(spec.title));
  }
  if (spec.buttonLabel) {
    gtk.symbols.gtk_file_dialog_set_accept_label(fileDialog, cstr(spec.buttonLabel));
  }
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

export const openDialogRun = (spec: OpenDialogSpec): DialogRun<string[]> => {
  const gtk = loadGtkDialogFFI();
  const fileDialog = gtk.symbols.gtk_file_dialog_new();
  if (fileDialog === null) {
    throw new FFIError('gtk_file_dialog_new() returned null');
  }
  const method = openDialogMethod(spec);
  applyPanelLabels(gtk, fileDialog, spec);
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

export const saveDialogRun = (spec: SaveDialogSpec): DialogRun<string> => {
  const gtk = loadGtkDialogFFI();
  const fileDialog = gtk.symbols.gtk_file_dialog_new();
  if (fileDialog === null) {
    throw new FFIError('gtk_file_dialog_new() returned null');
  }
  applyPanelLabels(gtk, fileDialog, spec);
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
