// The dialog backend contract (D024), re-exported by services.ts.

/** Electron message-box severity. Drives the `NSAlert` icon/style on macOS. */
export type MessageBoxType = 'none' | 'info' | 'error' | 'question' | 'warning';

export type MessageBoxSpec = {
  readonly message: string;
  readonly detail: string;
  readonly buttons: ReadonlyArray<string>;
  /** Electron's: the button Return picks; `-1` keeps the platform's own default. */
  readonly defaultId: number;
  /** The button Esc or a dismissal answers, already resolved with Electron's default rule. */
  readonly cancelId: number;
  /** Severity styling; omitted/`none` leaves the default warning style. */
  readonly type?: MessageBoxType;
  /** The box's window title; a macOS alert has none, as in Electron. */
  readonly title?: string;
  /** A checkbox under the text; absent or `''` shows none. */
  readonly checkboxLabel?: string;
  readonly checkboxChecked?: boolean;
  /** PNG bytes shown in place of the app icon. */
  readonly icon?: Uint8Array;
  /** macOS: the width of the text in points. */
  readonly textWidth?: number;
  /** Windows: plain buttons instead of command links. */
  readonly noLink?: boolean;
  /** The window to attach the box to (an `NSWindow` on macOS); absent or `0n` for none. */
  readonly parentWindow?: bigint;
  /** Ends the box as if cancelled; only a box shown as a macOS sheet can be ended. */
  readonly signal?: AbortSignal;
};

/** The clicked button's index, and the checkbox's final state (`false` without one). */
export type MessageBoxResult = { readonly response: number; readonly checkboxChecked: boolean };

/** Electron's options open and save panels share; each backend maps those its dialog has. */
type PanelSpec = {
  /** Allowed file extensions (without dots); empty means any file. */
  readonly extensions: ReadonlyArray<string>;
  readonly title?: string;
  /** The confirm button's label. */
  readonly buttonLabel?: string;
  /** macOS: text shown above the panel's fields. */
  readonly message?: string;
  readonly showHiddenFiles?: boolean;
  /** macOS: browse into packages such as `.app` bundles. */
  readonly treatPackageAsDirectory?: boolean;
  /** Windows: keep the chosen path out of the recent-documents list. */
  readonly dontAddToRecent?: boolean;
  /** The window to attach the panel to (an `NSWindow` on macOS); absent or `0n` for none. */
  readonly parentWindow?: bigint;
};

export type OpenDialogSpec = PanelSpec & {
  readonly canChooseFiles: boolean;
  readonly canChooseDirectories: boolean;
  readonly allowsMultipleSelection: boolean;
  /** Show the "New Folder" button so the user can create a directory in-panel. */
  readonly canCreateDirectories: boolean;
  /** Directory the panel opens at (`''` = system default / last location). */
  readonly defaultPath: string;
  /** macOS: return an alias's own path, not its target's. */
  readonly noResolveAliases?: boolean;
  /** Windows: let a path that does not exist be returned. */
  readonly promptToCreate?: boolean;
};

export type SaveDialogSpec = PanelSpec & {
  /** Electron's `defaultPath`: a file name, an absolute file path, or a directory to open at. */
  readonly defaultName: string;
  /** macOS: the label in front of the file name field. */
  readonly nameFieldLabel?: string;
  /** macOS: `false` hides the tags field; shown by default, as in Electron. */
  readonly showsTagField?: boolean;
  /** macOS: show the "New Folder" button. */
  readonly canCreateDirectories?: boolean;
  /** Linux: ask before replacing an existing file. */
  readonly showOverwriteConfirmation?: boolean;
};

/** The Promise forms must not block where the OS can help it; the `*Sync` forms block until answered. */
export type DialogBackend = {
  showMessageBox(spec: MessageBoxSpec): MessageBoxResult | Promise<MessageBoxResult>;
  showOpenDialog(spec: OpenDialogSpec): string[] | Promise<string[]>;
  showSaveDialog(spec: SaveDialogSpec): string | Promise<string>;
  showMessageBoxSync(spec: MessageBoxSpec): number;
  showOpenDialogSync(spec: OpenDialogSpec): string[];
  showSaveDialogSync(spec: SaveDialogSpec): string;
};
