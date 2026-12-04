import { EventEmitter } from 'node:events';
import { makeCancelableEvent } from '../../common/cancelable-event';
import { service } from '../platform/index';
import { app } from './app';
import type { NotificationHandle } from '../platform/services';

export type NotificationOptions = {
  readonly title?: string;
  readonly body?: string;
  readonly subtitle?: string;
  readonly silent?: boolean;
};

const { get: getBackend, setForTesting } = service('notification');

/** @internal */
export const setNotificationBackendForTesting = setForTesting;

/**
 * Emits `show`, `click` when the OS reports an activation, `close` except on macOS, and
 * `failed` with the reason when the OS refuses to show it.
 */
export class Notification extends EventEmitter {
  title: string;
  body: string;
  /** Secondary line under the title; macOS only, ignored elsewhere. */
  subtitle: string;
  silent: boolean;

  #handle: NotificationHandle | undefined;

  constructor(options: NotificationOptions = {}) {
    super();
    this.title = options.title ?? '';
    this.body = options.body ?? '';
    this.subtitle = options.subtitle ?? '';
    this.silent = options.silent ?? false;
  }

  /** `false` on macOS without an app bundle (D30) and on Linux without libnotify. */
  static isSupported(): boolean {
    return getBackend().isSupported();
  }

  /**
   * Dismisses a previously shown copy first, as Electron does. Where nothing can appear (see
   * {@link isSupported}) it emits `failed`, never `show`.
   */
  show(): void {
    this.close();
    if (!getBackend().isSupported()) {
      this.emit(
        'failed',
        makeCancelableEvent(),
        'notifications cannot be shown here (macOS needs an app bundle, Linux needs libnotify)',
      );
      return;
    }
    let handle: NotificationHandle;
    try {
      handle = getBackend().present({
        title: this.title,
        body: this.body,
        subtitle: this.subtitle,
        silent: this.silent,
        appName: app.getName(),
      });
    } catch (error) {
      this.emit(
        'failed',
        makeCancelableEvent(),
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    this.#handle = handle;
    handle.onClosed(() => {
      this.emit('close');
    });
    handle.onClick?.(() => {
      this.emit('click');
    });
    this.emit('show');
  }

  /** Idempotent; a no-op when nothing is showing. */
  close(): void {
    const handle = this.#handle;
    if (handle === undefined) {
      return;
    }
    this.#handle = undefined;
    handle.close();
  }
}
