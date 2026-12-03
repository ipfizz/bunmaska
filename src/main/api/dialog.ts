import { createLogger } from '../../common/logger';
import { service } from '../platform/index';
import type { BrowserWindow } from './browser-window';
import type { MessageBoxType } from '../platform/services';

export type MessageBoxOptions = {
  readonly message: string;
  readonly detail?: string;
  /**
   * Defaults to `['OK']`; the first is the default. Windows ignores the labels and
   * shows OK, OK/Cancel or Yes/No/Cancel by count.
   */
  readonly buttons?: ReadonlyArray<string>;
  /** The alert icon on macOS and Windows; ignored on Linux (GtkAlertDialog has no severity). */
  readonly type?: MessageBoxType;
};

export type MessageBoxReturnValue = {
  /** Index into `buttons`. */
  readonly response: number;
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

/** Electron's optional leading window: accepted, but the dialog is not attached as a sheet. */
type WithWindow<T> = [window: BrowserWindow, options: T];

export type Dialog = {
  showMessageBox(
    ...args: [options: MessageBoxOptions] | WithWindow<MessageBoxOptions>
  ): Promise<MessageBoxReturnValue>;
  showOpenDialog(
    ...args: [options?: OpenDialogOptions] | WithWindow<OpenDialogOptions>
  ): Promise<OpenDialogReturnValue>;
  showSaveDialog(
    ...args: [options?: SaveDialogOptions] | WithWindow<SaveDialogOptions>
  ): Promise<SaveDialogReturnValue>;
  showErrorBox(title: string, content: string): void;
};

export const dialog: Dialog = {
  async showMessageBox(...args) {
    const options = args.length === 2 ? args[1] : args[0];
    const response = await getBackend().showMessageBox({
      message: options.message,
      detail: options.detail ?? '',
      buttons: options.buttons ?? ['OK'],
      ...(options.type !== undefined ? { type: options.type } : {}),
    });
    return { response };
  },

  async showOpenDialog(...args) {
    const options = (args.length === 2 ? args[1] : args[0]) ?? {};
    const properties = options.properties ?? ['openFile'];
    const filePaths = await getBackend().showOpenDialog({
      canChooseFiles: properties.includes('openFile'),
      canChooseDirectories: properties.includes('openDirectory'),
      allowsMultipleSelection: properties.includes('multiSelections'),
      canCreateDirectories: properties.includes('createDirectory'),
      defaultPath: options.defaultPath ?? '',
      extensions: flattenFilterExtensions(options.filters),
    });
    return { canceled: filePaths.length === 0, filePaths };
  },

  async showSaveDialog(...args) {
    const options = (args.length === 2 ? args[1] : args[0]) ?? {};
    const filePath = await getBackend().showSaveDialog({
      defaultName: options.defaultPath ?? '',
      extensions: flattenFilterExtensions(options.filters),
    });
    return { canceled: filePath.length === 0, filePath };
  },

  // The uncaught-exception reporter calls this: a throw here would end the process it reports for.
  showErrorBox(title, content) {
    const fail = (error: unknown): void => log.warn('showErrorBox failed', error);
    try {
      Promise.resolve(
        getBackend().showMessageBox({
          message: title,
          detail: content,
          buttons: ['OK'],
          type: 'error',
        }),
      ).catch(fail);
    } catch (error) {
      fail(error);
    }
  },
};
