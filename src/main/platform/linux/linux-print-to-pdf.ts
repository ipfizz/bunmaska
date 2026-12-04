import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSCallback, type Pointer } from 'bun:ffi';
import { FFIError, UnsupportedPlatformError } from '../../../common/errors';
import { cstr } from '../cstr';
import { withDeadline } from '../deadline';
import { readBorrowedString, readGErrorMessage } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { GTK_FALSE, GTK_TRUE, loadGtkFFI } from './gtk-ffi';
import { connectSignal, deferCallbackClose, guarded, type SignalConnection } from './gtk-signals';
import { loadWebKitSessionFFI } from './webkit-session-ffi';

const PRINT_TIMEOUT_MS = 30_000;
/** `WebKitPrintOperation::finished`: `(operation, user_data) -> void`, also after `failed`. */
const FINISHED_CB_DEF = { args: ['ptr', 'ptr'], returns: 'void' } as const;
/** `WebKitPrintOperation::failed`: `(operation, GError*, user_data) -> void`. */
const FAILED_CB_DEF = { args: ['ptr', 'ptr', 'ptr'], returns: 'void' } as const;
/** `GtkPrinterFunc`: `(printer, data) -> gboolean`; TRUE stops the enumeration. */
const PRINTER_FUNC_DEF = { args: ['ptr', 'ptr'], returns: 'i32' } as const;
/** `GDestroyNotify`: `(data) -> void`, once the enumeration is over. */
const DESTROY_NOTIFY_DEF = { args: ['ptr'], returns: 'void' } as const;
/** GTK's file print backend; a builtin module from GTK 4.19.3, as WebKit's findFilePrinter knows. */
const FILE_BACKENDS: ReadonlySet<string> = new Set([
  'GtkPrintBackendFile',
  'GtkPrintBackendFileBuiltin',
]);

/** An enumeration's thunks, retained until its destroy notify: GTK may call them until then. */
const enumerating = new Set<JSCallback>();

/**
 * The name of GTK's file printer, found by its backend: GTK translates the name ("In Datei
 * drucken" in German) and WebKit picks the printer by that exact name. The file backend lists its
 * printer synchronously, so this never waits on the others.
 */
const filePrinterName = (): string | undefined => {
  const gtk = loadGtkFFI().symbols;
  const gobject = loadGObjectFFI().symbols;
  let name: string | undefined;
  const visit = new JSCallback(
    guarded((printer: Pointer, _data: Pointer): number => {
      const backend = gtk.gtk_printer_get_backend(printer);
      const type = backend === null ? null : gobject.g_type_name_from_instance(backend);
      if (!FILE_BACKENDS.has(readBorrowedString(type))) {
        return GTK_FALSE;
      }
      name = readBorrowedString(gtk.gtk_printer_get_name(printer));
      return GTK_TRUE;
    }, GTK_TRUE),
    PRINTER_FUNC_DEF,
  );
  const done = new JSCallback(() => {
    enumerating.delete(visit);
    enumerating.delete(done);
    deferCallbackClose([visit, done]);
  }, DESTROY_NOTIFY_DEF);
  enumerating.add(visit);
  enumerating.add(done);
  gtk.gtk_enumerate_printers(visit.ptr, null, done.ptr, GTK_FALSE);
  return name;
};

/** Print the view to a temporary PDF and return its bytes; a failed print rejects with WebKit's error. */
export const linuxPrintToPDF = (view: Pointer): Promise<Uint8Array> => {
  const printer = filePrinterName();
  if (printer === undefined) {
    return Promise.reject(
      new UnsupportedPlatformError("printToPDF needs GTK's file print backend, which is missing"),
    );
  }
  const wk = loadWebKitSessionFFI().symbols;
  const gtk = loadGtkFFI().symbols;
  const gobject = loadGObjectFFI().symbols;
  const operation = wk.webkit_print_operation_new(view);
  if (operation === null) {
    return Promise.reject(new FFIError('webkit_print_operation_new returned null'));
  }
  const settings = gtk.gtk_print_settings_new();
  if (settings === null) {
    gobject.g_object_unref(operation);
    return Promise.reject(new FFIError('gtk_print_settings_new returned null'));
  }
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-pdf-'));
  const path = join(dir, 'page.pdf');
  gtk.gtk_print_settings_set(settings, cstr('printer'), cstr(printer));
  gtk.gtk_print_settings_set(settings, cstr('output-file-format'), cstr('pdf'));
  gtk.gtk_print_settings_set(settings, cstr('output-uri'), cstr(pathToFileURL(path).href));
  wk.webkit_print_operation_set_print_settings(operation, settings);

  const connections: SignalConnection[] = [];
  /** Once, on settle or at the deadline: WebKit holds its own reference while a print runs. */
  const release = (): void => {
    const connected = connections.splice(0);
    for (const { handlerId } of connected) {
      gobject.g_signal_handler_disconnect(operation, handlerId);
    }
    deferCallbackClose([
      ...connected.map((connection) => connection.callback),
      {
        close: () => {
          gobject.g_object_unref(operation);
          gobject.g_object_unref(settings);
        },
      },
    ]);
    rmSync(dir, { recursive: true, force: true });
  };
  const printed = new Promise<Uint8Array>((resolve, reject) => {
    let failure: string | undefined;
    const failed = new JSCallback(
      guarded((_operation: Pointer, error: Pointer | null, _data: Pointer): void => {
        failure = (error === null ? '' : readGErrorMessage(error)) || 'the print failed';
      }, undefined),
      FAILED_CB_DEF,
    );
    const finished = new JSCallback((): void => {
      try {
        if (failure !== undefined) {
          throw new Error(`printToPDF failed: ${failure}`);
        }
        resolve(new Uint8Array(readFileSync(path)));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    }, FINISHED_CB_DEF);
    connections.push(connectSignal(operation, 'failed', failed));
    connections.push(connectSignal(operation, 'finished', finished));
    wk.webkit_print_operation_print(operation);
  });
  return withDeadline(printed, PRINT_TIMEOUT_MS, 'printToPDF').finally(release);
};
