import { currentPlatform, type Platform } from '../../common/platform';
import { type NativeImage, nativeImage } from './native-image';
import type {
  MessageBoxSpec,
  MessageBoxType,
  OpenDialogSpec,
  SaveDialogSpec,
} from '../platform/services';

// Electron's dialog options, and the backend-neutral specs they become.

export type MessageBoxSyncOptions = {
  readonly message: string;
  /** The alert icon on macOS and Windows; macOS shows `warning` and `error` alike, as Electron does. */
  readonly type?: MessageBoxType;
  /** Defaults to `['OK']`. Windows ignores the labels and shows OK, OK/Cancel or Yes/No/Cancel by count. */
  readonly buttons?: ReadonlyArray<string>;
  /** The button Return picks; by default the first (none on Linux), as in Electron. */
  readonly defaultId?: number;
  /** The window title; a macOS alert shows none, as in Electron. */
  readonly title?: string;
  readonly detail?: string;
  /** macOS: shown in place of the app icon. */
  readonly icon?: NativeImage | string;
  /** macOS: the width of the text in points. */
  readonly textWidth?: number;
  /** The button Esc picks; defaults to {@link defaultCancelId}. */
  readonly cancelId?: number;
  /** Windows: plain buttons instead of command links. */
  readonly noLink?: boolean;
  /** Read `&` in button labels as an access key, as Electron does: dropped on macOS, GTK's `_` on Linux. */
  readonly normalizeAccessKeys?: boolean;
};

export type MessageBoxOptions = MessageBoxSyncOptions & {
  /** Ends the box as if cancelled; on macOS only a box attached to a window can be ended. */
  readonly signal?: AbortSignal;
  /** macOS: a checkbox under the text, whose state comes back as `checkboxChecked`. */
  readonly checkboxLabel?: string;
  readonly checkboxChecked?: boolean;
};

export type MessageBoxReturnValue = {
  /** Index into `buttons`. */
  readonly response: number;
  /** The checkbox's state; `false` without one. Linux shows none and answers the state passed in. */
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

/** Electron's `normalizeAccessKeys` rewrite of one label for `platform`. */
export const normalizeAccessKey = (label: string, platform: Platform): string => {
  if (platform === 'macos') {
    return label.replace(/&(&?)/g, '$1');
  }
  if (platform === 'linux') {
    return label
      .replace(/_/g, '__')
      .replace(/&(.?)/g, (_match, after: string) => (after === '&' ? after : `_${after}`));
  }
  return label;
};

/** `extensions` carry NO leading dot; `*` means any. */
export type FileFilter = {
  readonly name: string;
  readonly extensions: ReadonlyArray<string>;
};

type PanelOptions = {
  readonly title?: string;
  /** The confirm button's label. */
  readonly buttonLabel?: string;
  /** macOS: text shown above the panel's fields. */
  readonly message?: string;
  /** Accepted, but no Mac App Store bookmarks are made. */
  readonly securityScopedBookmarks?: boolean;
};

export type OpenDialogOptions = PanelOptions & {
  /**
   * Defaults to `['openFile']`; off macOS `openDirectory` wins over `openFile`. `createDirectory`,
   * `noResolveAliases` and `treatPackageAsDirectory` are macOS's; `promptToCreate` and
   * `dontAddToRecent` Windows'.
   */
  readonly properties?: ReadonlyArray<
    | 'openFile'
    | 'openDirectory'
    | 'multiSelections'
    | 'showHiddenFiles'
    | 'createDirectory'
    | 'promptToCreate'
    | 'noResolveAliases'
    | 'treatPackageAsDirectory'
    | 'dontAddToRecent'
  >;
  /** The folder to open in, or a file path's folder; the Windows folder picker ignores it. */
  readonly defaultPath?: string;
  /** The selectable extensions are the union of every filter's; any file once one holds `*`. */
  readonly filters?: ReadonlyArray<FileFilter>;
};

export type OpenDialogReturnValue = {
  readonly canceled: boolean;
  readonly filePaths: string[];
  /** Electron's Mac App Store bookmarks; never set. */
  readonly bookmarks?: string[];
};

export type SaveDialogOptions = PanelOptions & {
  /** A file name, a full file path, or on macOS and Linux a folder to open in. */
  readonly defaultPath?: string;
  /** The allowed extensions are the union of every filter's; any file once one holds `*`. */
  readonly filters?: ReadonlyArray<FileFilter>;
  /** macOS: the label in front of the file name field. */
  readonly nameFieldLabel?: string;
  /** macOS: `false` hides the tags field. */
  readonly showsTagField?: boolean;
  /** `showOverwriteConfirmation` is Linux's and `dontAddToRecent` Windows'; the rest macOS's. */
  readonly properties?: ReadonlyArray<
    | 'showHiddenFiles'
    | 'createDirectory'
    | 'treatPackageAsDirectory'
    | 'showOverwriteConfirmation'
    | 'dontAddToRecent'
  >;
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
  /** Electron's Mac App Store bookmark; never set. */
  readonly bookmark?: string;
};

const iconBytes = (icon: NativeImage | string | undefined): { icon?: Uint8Array } => {
  const image = typeof icon === 'string' ? nativeImage.createFromPath(icon) : icon;
  return image === undefined || image.isEmpty() ? {} : { icon: image.toPNG() };
};

export const messageBoxSpec = (
  options: MessageBoxOptions,
  parentWindow: bigint,
): MessageBoxSpec => {
  if (options.checkboxChecked === true && !options.checkboxLabel) {
    throw new TypeError('checkboxChecked requires that checkboxLabel also be passed');
  }
  const labels = options.buttons ?? ['OK'];
  const buttons = options.normalizeAccessKeys
    ? labels.map((label) => normalizeAccessKey(label, currentPlatform()))
    : labels;
  const defaultId = options.defaultId ?? -1;
  return {
    message: options.message,
    detail: options.detail ?? '',
    buttons,
    defaultId,
    cancelId: options.cancelId ?? defaultCancelId(buttons, defaultId),
    ...(options.type !== undefined ? { type: options.type } : {}),
    title: options.title ?? '',
    checkboxLabel: options.checkboxLabel ?? '',
    checkboxChecked: options.checkboxChecked ?? false,
    ...iconBytes(options.icon),
    textWidth: options.textWidth ?? 0,
    noLink: options.noLink ?? false,
    parentWindow,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  };
};

const panelSpec = (options: PanelOptions, parentWindow: bigint) => ({
  title: options.title ?? '',
  buttonLabel: options.buttonLabel ?? '',
  message: options.message ?? '',
  parentWindow,
});

export const openDialogSpec = (
  options: OpenDialogOptions = {},
  parentWindow = 0n,
): OpenDialogSpec => {
  const properties = new Set(options.properties ?? ['openFile']);
  return {
    ...panelSpec(options, parentWindow),
    canChooseFiles: properties.has('openFile'),
    canChooseDirectories: properties.has('openDirectory'),
    allowsMultipleSelection: properties.has('multiSelections'),
    canCreateDirectories: properties.has('createDirectory'),
    showHiddenFiles: properties.has('showHiddenFiles'),
    noResolveAliases: properties.has('noResolveAliases'),
    treatPackageAsDirectory: properties.has('treatPackageAsDirectory'),
    promptToCreate: properties.has('promptToCreate'),
    dontAddToRecent: properties.has('dontAddToRecent'),
    defaultPath: options.defaultPath ?? '',
    extensions: flattenFilterExtensions(options.filters),
  };
};

export const saveDialogSpec = (
  options: SaveDialogOptions = {},
  parentWindow = 0n,
): SaveDialogSpec => {
  const properties = new Set(options.properties ?? []);
  return {
    ...panelSpec(options, parentWindow),
    defaultName: options.defaultPath ?? '',
    extensions: flattenFilterExtensions(options.filters),
    nameFieldLabel: options.nameFieldLabel ?? '',
    showsTagField: options.showsTagField ?? true,
    canCreateDirectories: properties.has('createDirectory'),
    showHiddenFiles: properties.has('showHiddenFiles'),
    treatPackageAsDirectory: properties.has('treatPackageAsDirectory'),
    showOverwriteConfirmation: properties.has('showOverwriteConfirmation'),
    dontAddToRecent: properties.has('dontAddToRecent'),
  };
};
