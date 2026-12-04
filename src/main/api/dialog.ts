import { createLogger } from '../../common/logger';
import { service } from '../platform/index';
import type { BrowserWindow } from './browser-window';
import {
  type MessageBoxOptions,
  type MessageBoxReturnValue,
  type MessageBoxSyncOptions,
  messageBoxSpec,
  type OpenDialogOptions,
  type OpenDialogReturnValue,
  openDialogSpec,
  type SaveDialogOptions,
  type SaveDialogReturnValue,
  saveDialogSpec,
} from './dialog-options';
import { currentWindowResolver } from './menu-popup';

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

export type Dialog = {
  showMessageBox(
    ...args: [options: MessageBoxOptions] | WithWindow<MessageBoxOptions>
  ): Promise<MessageBoxReturnValue>;
  /** Blocks until answered and returns the button index: a `close` listener can veto only this way. */
  showMessageBoxSync(
    ...args: [options: MessageBoxSyncOptions] | WithWindow<MessageBoxSyncOptions>
  ): number;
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
    // As in Electron, a signal aborted up front answers at once, as if cancelled.
    if (spec.signal?.aborted === true) {
      return { response: spec.cancelId, checkboxChecked: spec.checkboxChecked === true };
    }
    return getBackend().showMessageBox(spec);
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
