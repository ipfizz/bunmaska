import { createLogger } from '../../common/logger';
import { service } from '../platform/index';
import type { BrowserWindow } from './browser-window';
import type { MessageBoxSpec, MessageBoxType } from '../platform/services';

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

const messageBoxSpec = (options: MessageBoxOptions): MessageBoxSpec => {
  const buttons = options.buttons ?? ['OK'];
  const defaultId = options.defaultId ?? -1;
  return {
    message: options.message,
    detail: options.detail ?? '',
    buttons,
    defaultId,
    cancelId: options.cancelId ?? defaultCancelId(buttons, defaultId),
    ...(options.type !== undefined ? { type: options.type } : {}),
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
    const response = await getBackend().showMessageBox(messageBoxSpec(options));
    return { response, checkboxChecked: false };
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
        getBackend().showMessageBox(
          messageBoxSpec({ message: title, detail: content, type: 'error' }),
        ),
      ).catch(fail);
    } catch (error) {
      fail(error);
    }
  },
};
