import { createLogger } from '../../../common/logger';
import { loadUser32 } from './win32-ffi';
import {
  loadShell32,
  NIM_ADD,
  NIM_DELETE,
  NIM_MODIFY,
  type NotifyIconFields,
  notifyIconData,
} from './win32-shell-ffi';
import {
  createMessageWindow,
  type MessageHandler,
  type MessageWindow,
} from './windows-message-window';

const IDI_APPLICATION = 32512n;

/** The stock application icon: shared by the system, so never destroyed. */
export const stockAppIcon = (): bigint => loadUser32().symbols.LoadIconW(0n, IDI_APPLICATION);

/** What the icon shows; without `hIcon`, the stock application icon. */
export type NotifyIconContent = Partial<Pick<NotifyIconFields, 'hIcon' | 'tip' | 'info'>>;

/** One notification-area icon on its own hidden window, which receives the icon's messages. */
export type NotifyIcon = {
  readonly hwnd: bigint;
  readonly uid: number;
  /** `false` when the shell refused, e.g. while Explorer is not running. */
  add(content: NotifyIconContent): boolean;
  modify(content: NotifyIconContent): boolean;
  /** Removes the icon and destroys its window; idempotent. */
  remove(): void;
};

/** The native calls an icon makes; tests pass fakes. */
export type NotifyIconDeps = {
  readonly createWindow: (handler: MessageHandler) => MessageWindow;
  readonly notify: (operation: number, data: Uint8Array) => boolean;
  readonly stockIcon: () => bigint;
};

const realDeps: NotifyIconDeps = {
  createWindow: createMessageWindow,
  notify: (operation, data) => loadShell32().symbols.Shell_NotifyIconW(operation, data) !== 0,
  stockIcon: stockAppIcon,
};

const log = createLogger('windows-notify-icon');

const live = new Set<NotifyIcon>();
let nextUid = 1;
let exitHooked = false;

/**
 * Removes every live icon, at exit too: an icon whose window dies without NIM_DELETE stays in
 * the notification area until hovered, one more after each run (S10-06). Never throws, since a
 * throwing 'exit' listener skips the later ones, the engine's terminating hook included (D043).
 */
export const removeAllNotifyIcons = (): void => {
  for (const icon of [...live]) {
    try {
      icon.remove();
    } catch (error) {
      log.warn('could not remove a notification-area icon', error);
    }
  }
};

/** An icon whose `handler` gets the icon's `callbackMessage` and every other window message. */
export const createNotifyIcon = (
  callbackMessage: number,
  handler: MessageHandler,
  deps: NotifyIconDeps = realDeps,
): NotifyIcon => {
  if (!exitHooked) {
    exitHooked = true;
    process.on('exit', removeAllNotifyIcons);
  }
  const uid = nextUid++;
  const window = deps.createWindow(handler);
  const send = (operation: number, content: NotifyIconContent): boolean =>
    deps.notify(
      operation,
      notifyIconData({
        hwnd: window.hwnd,
        uid,
        callbackMessage,
        ...content,
        hIcon: content.hIcon ?? deps.stockIcon(),
      }),
    );
  const icon: NotifyIcon = {
    hwnd: window.hwnd,
    uid,
    add: (content) => send(NIM_ADD, content),
    modify: (content) => send(NIM_MODIFY, content),
    remove: () => {
      if (live.delete(icon)) {
        send(NIM_DELETE, { hIcon: 0n });
        window.destroy();
      }
    },
  };
  live.add(icon);
  return icon;
};
