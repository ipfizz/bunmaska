import { InvalidArgumentError } from '../../common/errors';
import type { BrowserWindow } from './browser-window';

export type MenuPopupOptions = {
  /** Defaults to the focused, else most-recent, window. */
  readonly window?: BrowserWindow;
  /** Content-relative; defaults to 0, not the mouse position (D040). */
  readonly x?: number;
  /** Content-relative; defaults to 0, not the mouse position (D040). */
  readonly y?: number;
};

export type PopupTarget = {
  popupMenu(menuHandle: bigint, x: number, y: number): void;
  closePopupMenu(): void;
  /** The OS window a dialog attaches to; `0n` for none. */
  nativeHandle?(): bigint;
};

/** Installed by browser-window at load: a runtime import of it here would be a cycle. */
export type WindowResolver = {
  focused(): PopupTarget | undefined;
  mostRecent(): PopupTarget | undefined;
  /** `undefined` when `window` is not a known open window. */
  resolve(window: unknown): PopupTarget | undefined;
  /** The window handed to `MenuItem.click`. */
  focusedWindow(): BrowserWindow | undefined;
};

let windowResolver: WindowResolver | undefined;

let installedResolver: WindowResolver | undefined;

/** The resolver the BrowserWindow module installed, or a test's. */
export const currentWindowResolver = (): WindowResolver | undefined => windowResolver;

/** Called once at load by the BrowserWindow module. */
export const installWindowResolver = (resolver: WindowResolver): void => {
  installedResolver = resolver;
  windowResolver = resolver;
};

/** `undefined` restores the BrowserWindow module's resolver. @internal */
export const setWindowResolverForTesting = (fake: WindowResolver | undefined): void => {
  windowResolver = fake ?? installedResolver;
};

/** Explicit → focused → most-recent → throw. @internal */
export const resolvePopupTarget = (
  options: MenuPopupOptions | undefined,
  resolver: WindowResolver,
): PopupTarget => {
  if (options?.window !== undefined) {
    const target = resolver.resolve(options.window);
    if (target === undefined) {
      throw new InvalidArgumentError('Menu.popup: the given window is not an open BrowserWindow');
    }
    return target;
  }
  const target = resolver.focused() ?? resolver.mostRecent();
  if (target === undefined) {
    throw new InvalidArgumentError(
      'Menu.popup: no window option and no open window to anchor the popup',
    );
  }
  return target;
};
