import { FFIType } from 'bun:ffi';
import { libraryAccessor } from '../library-accessor';
import { dlopenLinux } from './glib-ffi';

/** Needs GTK >= 4.10 (GtkAlertDialog/GtkFileDialog): Bun fails the whole table on older GTK. */
const LIBGTK_PATH = 'libgtk-4.so.1';

export const GTK_DIALOG_FFI_SYMBOLS = {
  gtk_alert_dialog_get_type: {
    args: [],
    returns: FFIType.u64,
  },
  gtk_alert_dialog_set_message: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  gtk_alert_dialog_set_detail: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  gtk_alert_dialog_set_modal: {
    args: [FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  // `labels` is a NULL-terminated `const char* const*`: `ptr()` of a BigUint64Array of cstr
  // pointers with a trailing 0n.
  gtk_alert_dialog_set_buttons: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_alert_dialog_set_default_button: {
    args: [FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  gtk_alert_dialog_set_cancel_button: {
    args: [FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  // (self, parent /*GtkWindow* | null*/, cancellable /*null*/, cb, user_data)
  gtk_alert_dialog_choose: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (self, result, error /*null*/) -> clicked button index (-1 on dismissal)
  gtk_alert_dialog_choose_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.i32,
  },
  gtk_file_dialog_new: {
    args: [],
    returns: FFIType.pointer,
  },
  gtk_file_dialog_set_title: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  // (self, accept_label) -> void; the confirm button's label.
  gtk_file_dialog_set_accept_label: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  gtk_file_dialog_set_modal: {
    args: [FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  gtk_file_dialog_set_initial_name: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  gtk_file_dialog_open: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (self, result, error /*null*/) -> GFile* (NULL on cancel)
  gtk_file_dialog_open_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (self, parent, cancellable, cb, user_data), like gtk_file_dialog_open.
  gtk_file_dialog_open_multiple: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (self, result, error /*null*/) -> GListModel* of GFile (transfer-full; NULL on cancel)
  gtk_file_dialog_open_multiple_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  gtk_file_dialog_select_folder: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (self, result, error /*null*/) -> GFile* (NULL on cancel)
  gtk_file_dialog_select_folder_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  gtk_file_dialog_select_multiple_folders: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (self, result, error /*null*/) -> GListModel* of GFile (transfer-full; NULL on cancel)
  gtk_file_dialog_select_multiple_folders_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (self, GFile*) -> void. The dialog takes its own ref; the caller still unrefs its GFile.
  gtk_file_dialog_set_initial_folder: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (self, GFile*) -> void. Sets the initial folder AND name from the file's parent and basename.
  gtk_file_dialog_set_initial_file: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_file_dialog_save: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_file_dialog_save_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  gtk_file_filter_new: {
    args: [],
    returns: FFIType.pointer,
  },
  gtk_file_filter_add_pattern: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  gtk_file_dialog_set_default_filter: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
} as const;

export const loadGtkDialogFFI = libraryAccessor('linux', 'loadGtkDialogFFI()', () =>
  dlopenLinux(LIBGTK_PATH, GTK_DIALOG_FFI_SYMBOLS),
);
