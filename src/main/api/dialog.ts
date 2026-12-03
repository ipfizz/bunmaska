import { createLogger } from '../../common/logger';
import { service } from '../platform/index';
import type { BrowserWindow } from './browser-window';
import { currentWindowResolver } from './menu-popup';
import type {
  MessageBoxSpec,
  MessageBoxType,
  OpenDialogSpec,
  SaveDialogSpec,
} from '../platform/services';

export type MessageBoxOptions = {
  readonly message: string;
  readonly detail?: string;
  /** Defaults to `['OK']`. Windows ignores the labels and shows OK, OK/Cancel or Yes/No/Cancel by count. */
  readonly buttons?: ReadonlyArray<string>;
  /** The button Return picks; by default the first (none on Linux), as in Electron. */
  readonly defaultId?: number;
  /** The button Esc picks; defaults to {@link defaultCancelId}. */
  readonly cancelId?: number;
  /** The alert icon on macOS and Windows; ignored on Linux (GtkAlertDialog has no severity). */
  readonly type?: MessageBoxType;
};

export type MessageBoxReturnValue = {
  /** Index into `buttons`. */
  readonly response: number;
  /** Always `false`: `checkboxLabel` is not shown. */
  readonly checkboxChecked: boolean;
};

/** Electron's default `cancelId`: the first 'cancel' or 'no' button, else 1 when `defaultId` is 0, else 0. */
export const defaultCancelId = (buttons: ReadonlyArray<string>, defaultId: number): number => {
  const labelled = buttons.findIndex((label) => ['cancel', 'no'].includes(label.toLowerCase()));
  if (labelled >= 0) {
    return labelled;
  }
  return defaultId === 0 && buttons.length > 1 ? 1 : 0;
};

const messageBoxSpec = (options: MessageBoxOptions, parentWindow: bigint): MessageBoxSpec => {
  const buttons = options.buttons ?? ['OK'];
  const defaultId = options.defaultId ?? -1;
  return {
    message: options.message,
    detail: options.detail ?? '',
    buttons,
    defaultId,
    cancelId: options.cancelId ?? defaultCancelId(buttons, defaultId),
    ...(options.type !== undefined ? { type: options.type } : {}),
    parentWindow,
  };
};

/** `extensions` carry NO leading dot; `*` means any. */
export type FileFilter = {
  readonly name: string;
  readonly extensions: ReadonlyArray<string>;
};

export type OpenDialogOptions = {
  /** Defaults to `['openFile']`; off macOS `openDirectory` wins over `openFile`; `createDirectory` is macOS only. */
  readonly properties?: ReadonlyArray<
    'openFile' | 'openDirectory' | 'multiSelections' | 'createDirectory'
  >;
  /** The folder to open in, or a file path's folder; the Windows folder picker ignores it. */
  readonly defaultPath?: string;
  /** The selectable extensions are the union of every filter's; any file once one holds `*`. */
  readonly filters?: ReadonlyArray<FileFilter>;
};

export type OpenDialogReturnValue = {
  readonly canceled: boolean;
  readonly filePaths: string[];
};

export type SaveDialogOptions = {
  /** A file name, a full file path, or on macOS and Linux a folder to open in. */
  readonly defaultPath?: string;
  /** The allowed extensions are the union of every filter's; any file once one holds `*`. */
  readonly filters?: ReadonlyArray<FileFilter>;
};

/** Deduped; `[]` (any file) when a filter holds the `*` wildcard, as Electron's 'All Files'. */
export const flattenFilterExtensions = (filters?: ReadonlyArray<FileFilter>): string[] => {
  if (filters === undefined || filters.some((filter) => filter.extensions.includes('*'))) {
    return [];
  }
  return [...new Set(filters.flatMap((filter) => filter.extensions))];
};

export type SaveDialogReturnValue = {
  readonly canceled: boolean;
  readonly filePath: string;
};

const { get: getBackend, setForTesting } = service('dialog');

/** @internal */
export const setDialogBackendForTesting = setForTesting;

const log = createLogger('dialog');

/** Electron's optional leading window: on macOS the dialog attaches to it as a sheet. */
type WithWindow<T> = [window: BrowserWindow, options: T];

const optionsOf = <T>(args: [options?: T] | WithWindow<T>): T | undefined =>
  args.length === 2 ? args[1] : args[0];

/** The leading window's native handle, `0n` without one. */
const parentOf = <T>(args: [options?: T] | WithWindow<T>): bigint =>
  args.length === 2 ? (currentWindowResolver()?.resolve(args[0])?.nativeHandle?.() ?? 0n) : 0n;

const openDialogSpec = (options: OpenDialogOptions = {}, parentWindow = 0n): OpenDialogSpec => {
  const properties = options.properties ?? ['openFile'];
  return {
    canChooseFiles: properties.includes('openFile'),
    canChooseDirectories: properties.includes('openDirectory'),
    allowsMultipleSelection: properties.includes('multiSelections'),
    canCreateDirectories: properties.includes('createDirectory'),
    defaultPath: options.defaultPath ?? '',
    extensions: flattenFilterExtensions(options.filters),
    parentWindow,
  };
};

const saveDialogSpec = (options: SaveDialogOptions = {}, parentWindow = 0n): SaveDialogSpec => ({
  defaultName: options.defaultPath ?? '',
  extensions: flattenFilterExtensions(options.filters),
  parentWindow,
});

export type Dialog = {
  showMessageBox(
    ...args: [options: MessageBoxOptions] | WithWindow<MessageBoxOptions>
  ): Promise<MessageBoxReturnValue>;
  /** Blocks until answered and returns the button index: a `close` listener can veto only this way. */
  showMessageBoxSync(...args: [options: MessageBoxOptions] | WithWindow<MessageBoxOptions>): number;
  showOpenDialog(
    ...args: [options?: OpenDialogOptions] | WithWindow<OpenDialogOptions>
  ): Promise<OpenDialogReturnValue>;
  /** `undefined` when canceled. */
  showOpenDialogSync(
    ...args: [options?: OpenDialogOptions] | WithWindow<OpenDialogOptions>
  ): string[] | undefined;
  showSaveDialog(
    ...args: [options?: SaveDialogOptions] | WithWindow<SaveDialogOptions>
  ): Promise<SaveDialogReturnValue>;
  /** `''` when canceled. */
  showSaveDialogSync(
    ...args: [options?: SaveDialogOptions] | WithWindow<SaveDialogOptions>
  ): string;
  showErrorBox(title: string, content: string): void;
};

export const dialog: Dialog = {
  async showMessageBox(...args) {
    const spec = messageBoxSpec(optionsOf(args) ?? { message: '' }, parentOf(args));
    return { response: await getBackend().showMessageBox(spec), checkboxChecked: false };
  },

  showMessageBoxSync(...args) {
    const spec = messageBoxSpec(optionsOf(args) ?? { message: '' }, parentOf(args));
    return getBackend().showMessageBoxSync(spec);
  },

  async showOpenDialog(...args) {
    const filePaths = await getBackend().showOpenDialog(
      openDialogSpec(optionsOf(args), parentOf(args)),
    );
    return { canceled: filePaths.length === 0, filePaths };
  },

  showOpenDialogSync(...args) {
    const filePaths = getBackend().showOpenDialogSync(
      openDialogSpec(optionsOf(args), parentOf(args)),
    );
    return filePaths.length === 0 ? undefined : filePaths;
  },

  async showSaveDialog(...args) {
    const filePath = await getBackend().showSaveDialog(
      saveDialogSpec(optionsOf(args), parentOf(args)),
    );
    return { canceled: filePath.length === 0, filePath };
  },

  showSaveDialogSync(...args) {
    return getBackend().showSaveDialogSync(saveDialogSpec(optionsOf(args), parentOf(args)));
  },

  // The uncaught-exception reporter calls this: a throw here would end the process it reports for.
  showErrorBox(title, content) {
    const fail = (error: unknown): void => log.warn('showErrorBox failed', error);
    try {
      Promise.resolve(
        getBackend().showMessageBox(
          messageBoxSpec({ message: title, detail: content, type: 'error' }, 0n),
        ),
      ).catch(fail);
    } catch (error) {
      fail(error);
    }
  },
};
