import { ptr } from 'bun:ffi';
import { statSync } from 'node:fs';
import { FFIError } from '../../../common/errors';
import { dirname, join } from 'node:path';
import type { DialogBackend, OpenDialogSpec, SaveDialogSpec } from '../services';
import { fromWide, wstr } from './win32';
import { loadComdlg32 } from './win32-dialog-ffi';
import { loadOle32, loadUser32 } from './win32-ffi';
import { loadShell32 } from './win32-shell-ffi';
import { showMessageBox } from './windows-message-box';

// Every dialog here runs its own modal loop until dismissed, so (like macOS runModal) the
// native calls cannot run on CI; only the pure mapping below is tested.

// OPENFILENAMEW flags.
const OFN_HIDEREADONLY = 0x4;
const OFN_NOCHANGEDIR = 0x8;
const OFN_OVERWRITEPROMPT = 0x2;
const OFN_PATHMUSTEXIST = 0x800;
const OFN_FILEMUSTEXIST = 0x1000;
const OFN_CREATEPROMPT = 0x2000;
const OFN_ALLOWMULTISELECT = 0x200;
const OFN_EXPLORER = 0x80000;
const OFN_DONTADDTORECENT = 0x02000000;
const OFN_FORCESHOWHIDDEN = 0x10000000;

// BROWSEINFOW flags.
const BIF_RETURNONLYFSDIRS = 0x1;
const BIF_NEWDIALOGSTYLE = 0x40;

/** `sizeof(OPENFILENAMEW)` (x64) and the field offsets used below. */
const OFN_SIZE = 152;
const OFN_OWNER_OFFSET = 8; // hwndOwner
const OFN_FILTER_OFFSET = 24; // lpstrFilter
const OFN_FILTER_INDEX_OFFSET = 44; // nFilterIndex
const OFN_FILE_OFFSET = 48; // lpstrFile (output buffer)
const OFN_MAX_FILE_OFFSET = 56; // nMaxFile (in WCHARs)
const OFN_INITIAL_DIR_OFFSET = 80; // lpstrInitialDir
const OFN_TITLE_OFFSET = 88; // lpstrTitle
const OFN_FLAGS_OFFSET = 96; // Flags
const OFN_DEF_EXT_OFFSET = 104; // lpstrDefExt
/** `sizeof(BROWSEINFOW)` (x64) and the field offsets used below. */
const BI_SIZE = 64;
const BI_OWNER_OFFSET = 0; // hwndOwner
const BI_DISPLAY_NAME_OFFSET = 16; // pszDisplayName
const BI_TITLE_OFFSET = 24; // lpszTitle
const BI_FLAGS_OFFSET = 32; // ulFlags

/** In WCHARs: one long path, and a multi-select list of thousands of names. */
const FILE_BUFFER_WCHARS = 32768;
const MULTI_FILE_BUFFER_WCHARS = 1 << 20;
const MAX_PATH_WCHARS = 260;

/**
 * Build the `OPENFILENAMEW` filter string from extensions (no dots): a NUL-
 * separated `Display\0pattern\0…` list ending in a single NUL (the wide-string
 * encoder adds the terminating second NUL). Empty extensions → "All Files". Pure.
 */
export const buildFileFilter = (extensions: ReadonlyArray<string>): string => {
  if (extensions.length === 0) {
    return 'All Files (*.*)\0*.*\0';
  }
  const patterns = extensions.map((ext) => `*.${ext}`).join(';');
  return `Files (${patterns})\0${patterns}\0All Files (*.*)\0*.*\0`;
};

/**
 * Parse a `GetOpenFileNameW` result (NUL-separated, read up to the double-NUL)
 * into absolute paths. One segment = a single file; multiple = a directory
 * followed by file names (multi-select), joined back into full paths. Pure.
 */
export const parseSelectedPaths = (decoded: string): string[] => {
  const parts = decoded.split('\0').filter((part) => part.length > 0);
  if (parts.length <= 1) {
    return parts;
  }
  const [directory, ...names] = parts;
  return names.map((name) => join(directory ?? '', name));
};

/** The folder an open dialog starts in: `defaultPath` itself, or its parent for a file. */
export const initialDirectory = (defaultPath: string): string =>
  defaultPath.length === 0 || statSync(defaultPath, { throwIfNoEntry: false })?.isDirectory()
    ? defaultPath
    : dirname(defaultPath);

/**
 * Decode the `lpstrFile` buffer after a confirmed file dialog. A single-select result
 * stops at the first NUL: the dialog does not clear the pre-filled default name's tail.
 */
export const readFileDialogResult = (buffer: Uint8Array, multi: boolean): string[] => {
  if (!multi) {
    const path = fromWide(buffer);
    return path.length > 0 ? [path] : [];
  }
  const list = new TextDecoder('utf-16le').decode(buffer);
  const end = list.indexOf('\0\0'); // a double NUL ends the list
  return parseSelectedPaths(end < 0 ? list : list.slice(0, end));
};

/** What one `GetOpenFileNameW`/`GetSaveFileNameW` call shows. */
export type FileDialogRequest = {
  /** The window the dialog is modal to; `0n` for none. */
  readonly owner: bigint;
  readonly flags: number;
  /** `''` keeps Windows' own "Open" or "Save As". */
  readonly title: string;
  /** Without dots; the first is appended to a name typed without an extension, as in Electron. */
  readonly extensions: ReadonlyArray<string>;
  readonly defaultName: string;
  readonly initialDir: string;
};

/** An `OPENFILENAMEW` whose pointer fields reach into `keepAlive`, which must outlive the call. */
export type OpenFileName = {
  readonly ofn: Uint8Array;
  /** `lpstrFile`, which holds the chosen path(s) after the call. */
  readonly file: Uint8Array;
  readonly keepAlive: readonly Uint8Array[];
};

export const openFileName = (request: FileDialogRequest): OpenFileName => {
  const multi = (request.flags & OFN_ALLOWMULTISELECT) !== 0;
  const fileWchars = multi ? MULTI_FILE_BUFFER_WCHARS : FILE_BUFFER_WCHARS;
  const file = new Uint8Array(fileWchars * 2);
  file.set(wstr(request.defaultName).subarray(0, file.length - 2));
  const ofn = new Uint8Array(OFN_SIZE);
  const view = new DataView(ofn.buffer);
  const keepAlive: Uint8Array[] = [];
  const pointTo = (offset: number, buffer: Uint8Array): void => {
    keepAlive.push(buffer);
    view.setBigUint64(offset, BigInt(ptr(buffer)), true);
  };
  view.setUint32(0, OFN_SIZE, true); // lStructSize
  view.setBigUint64(OFN_OWNER_OFFSET, request.owner, true);
  pointTo(OFN_FILTER_OFFSET, wstr(buildFileFilter(request.extensions)));
  view.setUint32(OFN_FILTER_INDEX_OFFSET, 1, true);
  pointTo(OFN_FILE_OFFSET, file);
  view.setUint32(OFN_MAX_FILE_OFFSET, fileWchars, true);
  if (request.initialDir.length > 0) {
    pointTo(OFN_INITIAL_DIR_OFFSET, wstr(request.initialDir));
  }
  if (request.title.length > 0) {
    pointTo(OFN_TITLE_OFFSET, wstr(request.title));
  }
  view.setUint32(OFN_FLAGS_OFFSET, request.flags, true);
  const [defaultExtension] = request.extensions;
  if (defaultExtension !== undefined) {
    pointTo(OFN_DEF_EXT_OFFSET, wstr(defaultExtension));
  }
  return { ofn, file, keepAlive };
};

/**
 * Buffers a running dialog reads through raw pointers, held here so a GC cannot free one: the
 * dialog's modal loop still runs page callbacks, so JS allocates while it is open (S09-01).
 */
const runningDialogBuffers = new Set<readonly Uint8Array[]>();

/**
 * Run a `GetOpenFileNameW`/`GetSaveFileNameW`-shaped call and return the chosen path(s), `[]` when
 * the user cancelled. A failure throws: reported as a cancel, it would drop the user's choice.
 */
export const runFileDialog = (
  call: (ofn: Uint8Array) => number,
  request: FileDialogRequest,
  extendedError: () => number = () => loadComdlg32().symbols.CommDlgExtendedError(),
): string[] => {
  const { ofn, file, keepAlive } = openFileName(request);
  runningDialogBuffers.add(keepAlive);
  try {
    if (call(ofn) === 0) {
      const error = extendedError();
      if (error !== 0) {
        throw new FFIError(`the file dialog failed: CommDlgExtendedError 0x${error.toString(16)}`);
      }
      return [];
    }
  } finally {
    runningDialogBuffers.delete(keepAlive);
  }
  return readFileDialogResult(file, (request.flags & OFN_ALLOWMULTISELECT) !== 0);
};

/**
 * The window a dialog is modal to: the one passed in, else this thread's active window. A dialog
 * blocks Bun's only thread while its modal loop still runs page callbacks, so a window it leaves
 * enabled can open a second dialog inside the first (S10-07).
 */
const dialogOwner = (parentWindow: bigint | undefined): bigint =>
  parentWindow !== undefined && parentWindow !== 0n
    ? parentWindow
    : loadUser32().symbols.GetActiveWindow();

/** Show the legacy folder picker, returning the chosen directory or `[]` on cancel. */
const runFolderDialog = (owner: bigint, title: string): string[] => {
  const titleBuffer = wstr(title.length > 0 ? title : 'Select Folder');
  const displayBuffer = new Uint8Array(MAX_PATH_WCHARS * 2);
  const bi = new Uint8Array(BI_SIZE);
  const view = new DataView(bi.buffer);
  view.setBigUint64(BI_OWNER_OFFSET, owner, true);
  view.setBigUint64(BI_DISPLAY_NAME_OFFSET, BigInt(ptr(displayBuffer)), true);
  view.setBigUint64(BI_TITLE_OFFSET, BigInt(ptr(titleBuffer)), true);
  view.setUint32(BI_FLAGS_OFFSET, BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE, true);
  const shell32 = loadShell32().symbols;
  const keepAlive = [titleBuffer, displayBuffer];
  runningDialogBuffers.add(keepAlive);
  let pidl: bigint;
  try {
    pidl = shell32.SHBrowseForFolderW(bi);
  } finally {
    runningDialogBuffers.delete(keepAlive);
  }
  if (pidl === 0n) {
    return [];
  }
  const pathBuffer = new Uint8Array(FILE_BUFFER_WCHARS * 2);
  const ok = shell32.SHGetPathFromIDListEx(pidl, pathBuffer, FILE_BUFFER_WCHARS, 0);
  loadOle32().symbols.CoTaskMemFree(pidl); // the shell allocated the PIDL
  if (ok === 0) {
    throw new FFIError('the folder dialog returned a folder with no file system path');
  }
  return [fromWide(pathBuffer)];
};

/** The flags both file dialogs take from Electron's shared properties. */
const panelFlags = (spec: OpenDialogSpec | SaveDialogSpec): number =>
  OFN_EXPLORER |
  OFN_PATHMUSTEXIST |
  OFN_HIDEREADONLY |
  OFN_NOCHANGEDIR |
  (spec.showHiddenFiles === true ? OFN_FORCESHOWHIDDEN : 0) |
  (spec.dontAddToRecent === true ? OFN_DONTADDTORECENT : 0);

/** The open dialog's flags; `promptToCreate` asks before taking a name that does not exist. */
export const openDialogFlags = (spec: OpenDialogSpec): number =>
  panelFlags(spec) |
  (spec.promptToCreate === true ? OFN_CREATEPROMPT : OFN_FILEMUSTEXIST) |
  (spec.allowsMultipleSelection ? OFN_ALLOWMULTISELECT : 0);

const showOpenDialog = (spec: OpenDialogSpec): string[] => {
  // Electron: an open dialog cannot pick both on Windows, so openDirectory wins.
  if (spec.canChooseDirectories) {
    // ponytail: ignores defaultPath; BFFM_SETSELECTION adds it
    return runFolderDialog(dialogOwner(spec.parentWindow), spec.title ?? '');
  }
  return runFileDialog((ofn) => loadComdlg32().symbols.GetOpenFileNameW(ofn), {
    owner: dialogOwner(spec.parentWindow),
    flags: openDialogFlags(spec),
    title: spec.title ?? '',
    extensions: spec.extensions,
    defaultName: '',
    initialDir: initialDirectory(spec.defaultPath),
  });
};

const showSaveDialog = (spec: SaveDialogSpec): string => {
  const [path] = runFileDialog((ofn) => loadComdlg32().symbols.GetSaveFileNameW(ofn), {
    owner: dialogOwner(spec.parentWindow),
    flags: panelFlags(spec) | OFN_OVERWRITEPROMPT,
    title: spec.title ?? '',
    extensions: spec.extensions,
    defaultName: spec.defaultName,
    initialDir: '',
  });
  return path ?? '';
};

// Every Windows dialog runs its own modal loop, so Electron's *Sync forms are the same calls.
export const windowsDialogBackend: DialogBackend = {
  // MessageBoxW has no checkbox, so it answers the state passed in, as Linux does.
  showMessageBox: (spec) => ({
    response: showMessageBox(spec, dialogOwner(spec.parentWindow)),
    checkboxChecked: spec.checkboxChecked === true,
  }),
  showOpenDialog,
  showSaveDialog,
  showMessageBoxSync: (spec) => showMessageBox(spec, dialogOwner(spec.parentWindow)),
  showOpenDialogSync: showOpenDialog,
  showSaveDialogSync: showSaveDialog,
};
