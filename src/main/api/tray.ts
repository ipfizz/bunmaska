import { EventEmitter } from 'node:events';
import { service } from '../platform/index';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from './app';
import { type Menu, realizeMenu } from './menu';
import { isTemplateFilename, type NativeImage } from './native-image';
import { screen } from './screen';
import type { Rect } from '../platform/native';
import type { TrayImageOptions, TrayInstance } from '../platform/services';

export type TrayImage = string | NativeImage;

const { get: getBackend, setForTesting } = service('tray');

/** @internal */
export const setTrayBackendForTesting = setForTesting;

const imageOptions = (image: TrayImage): TrayImageOptions => ({
  template: typeof image === 'string' ? isTemplateFilename(image) : image.isTemplateImage(),
});

const NO_BOUNDS: Rect = { x: 0, y: 0, width: 0, height: 0 };

/**
 * `click` fires on macOS only while no context menu is set: AppKit consumes the click to show
 * it. Linux needs `BUNMASKA_ENABLE_LINUX_TRAY=1`, else the tray is inert. A bad image path
 * leaves the icon unset. Every method is a no-op after {@link destroy}.
 */
export class Tray extends EventEmitter {
  #instance: TrayInstance;
  #destroyed = false;
  #iconDir: { readonly path: string; readonly remove: () => void } | undefined;

  constructor(image: TrayImage) {
    super();
    this.#instance = getBackend().create(
      this.#resolveImagePath(image),
      imageOptions(image),
      app.getName(),
    );
    // Electron's (event, bounds, position): menubar apps place their window under the icon. No modifier keys.
    this.#instance.onClick(() => {
      this.emit('click', {}, this.getBounds(), screen.getCursorScreenPoint());
    });
  }

  #resolveImagePath(image: TrayImage): string {
    if (typeof image === 'string') {
      return image;
    }
    if (this.#iconDir === undefined) {
      const path = mkdtempSync(join(tmpdir(), 'bunmaska-tray-'));
      // Most apps quit without destroy(), and Windows never empties %TEMP%.
      const remove = (): void => rmSync(path, { recursive: true, force: true });
      process.once('exit', remove);
      this.#iconDir = { path, remove };
    }
    const file = join(this.#iconDir.path, 'icon.png');
    writeFileSync(file, image.toPNG());
    return file;
  }

  setToolTip(toolTip: string): void {
    if (this.#destroyed) {
      return;
    }
    this.#instance.setToolTip(toolTip);
  }

  /** Text beside the icon in the macOS status bar. */
  setTitle(title: string): void {
    if (this.#destroyed) {
      return;
    }
    this.#instance.setTitle(title);
  }

  setImage(image: TrayImage): void {
    if (this.#destroyed) {
      return;
    }
    this.#instance.setImage(this.#resolveImagePath(image), imageOptions(image));
  }

  /** `null` clears it. Shown on click on macOS; right-click on Windows; Linux panels draw it (dbusmenu). */
  setContextMenu(menu: Menu | null): void {
    if (this.#destroyed) {
      return;
    }
    this.#instance.setContextMenu(menu === null ? null : { realize: () => realizeMenu(menu) });
  }

  /** Screen coordinates; all zeros where the platform cannot tell (Linux), as in Electron. */
  getBounds(): Rect {
    return this.#destroyed ? NO_BOUNDS : (this.#instance.getBounds?.() ?? NO_BOUNDS);
  }

  /** Idempotent. */
  destroy(): void {
    if (this.#destroyed) {
      return;
    }
    this.#destroyed = true;
    this.#instance.destroy();
    if (this.#iconDir !== undefined) {
      process.removeListener('exit', this.#iconDir.remove);
      this.#iconDir.remove();
    }
  }

  isDestroyed(): boolean {
    return this.#destroyed;
  }
}
