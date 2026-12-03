import { warnInert } from '../member-shims';
import type { NativeWindow } from '../platform/native';

/**
 * A window's copy of the application menu bar, which Linux and Windows show per window. macOS has
 * one app-wide bar and no `setMenuBarVisible`, so there this only keeps state, as Electron does.
 */
export class WindowMenuBar {
  #removed = false;
  #visible = true;
  #autoHide: boolean;
  readonly #native: () => NativeWindow;

  constructor(native: () => NativeWindow, autoHide: boolean) {
    this.#native = native;
    this.#autoHide = autoHide;
    if (autoHide) {
      this.#apply();
    }
  }

  get visible(): boolean {
    return !this.#removed && this.#visible && !this.#autoHide;
  }

  get autoHide(): boolean {
    return this.#autoHide;
  }

  /** `null` removes the bar; a menu brings back the application menu, the only one a bar shows. */
  setMenu(menu: object | null): void {
    if (menu !== null && this.#native().setMenuBarVisible !== undefined) {
      warnInert('BrowserWindow.setMenu');
    }
    this.#removed = menu === null;
    this.#apply();
  }

  setVisible(visible: boolean): void {
    this.#visible = visible;
    this.#apply();
  }

  setAutoHide(hide: boolean): void {
    this.#autoHide = hide;
    this.#apply();
  }

  #apply(): void {
    this.#native().setMenuBarVisible?.(this.visible);
  }
}
