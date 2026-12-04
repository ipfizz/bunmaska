import { FFIError } from '../../../common/errors';
import type { NotificationBackend, NotificationHandle, NotificationSpec } from '../services';
import type { MessageHandler } from './windows-message-window';
import { createNotifyIcon, type NotifyIcon, type NotifyIconContent } from './windows-notify-icon';

// A notification is a tray-icon balloon, which Windows 10/11 shows as a toast; flat C, no
// WinRT COM. ponytail: no rich toasts, add them with the WinRT toast API.

/** The notification icon's callback message (WM_APP range). */
export const WM_NOTIFICATION = 0x8000 + 2;

const NIIF_INFO = 0x1;
const NIIF_NOSOUND = 0x10;

/** Balloon-dismissal notification codes (in the low word of the callback `lParam`). */
const NIN_BALLOONHIDE = 0x0403;
const NIN_BALLOONTIMEOUT = 0x0404;
const NIN_BALLOONUSERCLICK = 0x0405;

/** The `dwInfoFlags` for a notification balloon (info icon; muted when silent). Pure. */
export const notificationInfoFlags = (silent: boolean): number =>
  NIIF_INFO | (silent ? NIIF_NOSOUND : 0);

/** Whether a callback message is this notification's balloon dismissal. Pure. */
export const isBalloonDismiss = (
  message: number,
  wParam: number,
  lParam: number,
  uid: number,
): boolean => {
  if (message !== WM_NOTIFICATION || wParam !== uid) {
    return false;
  }
  const code = lParam & 0xffff;
  return code === NIN_BALLOONHIDE || code === NIN_BALLOONTIMEOUT || code === NIN_BALLOONUSERCLICK;
};

/** A user click on the balloon (distinct from timeout/hide). Pure. */
export const isBalloonClick = (
  message: number,
  wParam: number,
  lParam: number,
  uid: number,
): boolean =>
  message === WM_NOTIFICATION && wParam === uid && (lParam & 0xffff) === NIN_BALLOONUSERCLICK;

/** The balloon for `spec`, under the stock application icon. */
const balloon = (spec: NotificationSpec): NotifyIconContent => ({
  info: {
    // The subtitle (where present) prefixes the body as a first line.
    text: spec.subtitle.length > 0 ? `${spec.subtitle}\n${spec.body}` : spec.body,
    title: spec.title,
    flags: notificationInfoFlags(spec.silent),
  },
});

/** `createIcon` is the native icon factory; tests pass a fake. */
export const createWindowsNotificationBackend = (
  createIcon: (callbackMessage: number, handler: MessageHandler) => NotifyIcon = createNotifyIcon,
): NotificationBackend => ({
  // The balloon mechanism is always available on Windows.
  isSupported: (): boolean => true,

  present(spec: NotificationSpec): NotificationHandle {
    let closedCallback: (() => void) | undefined;
    let clickCallback: (() => void) | undefined;
    let dismissed = false;

    // The balloon dismissal that calls this only ever arrives later via the pump, after `icon` is set.
    const icon = createIcon(WM_NOTIFICATION, (message, wParam, lParam) => {
      const iconId = Number(wParam);
      const code = Number(lParam);
      if (dismissed || !isBalloonDismiss(message, iconId, code, icon.uid)) {
        return;
      }
      // Gone before the click listener runs: it may close() or show() again, or throw.
      dismissed = true;
      icon.remove();
      try {
        if (isBalloonClick(message, iconId, code, icon.uid)) {
          clickCallback?.();
        }
      } finally {
        closedCallback?.();
      }
    });
    if (!icon.add(balloon(spec))) {
      icon.remove();
      throw new FFIError('Shell_NotifyIconW refused the notification: is Explorer running?');
    }

    return {
      close(): void {
        if (dismissed) {
          return;
        }
        dismissed = true;
        icon.remove();
        closedCallback?.();
      },
      onClosed(callback: () => void): void {
        closedCallback = callback;
      },
      onClick(callback: () => void): void {
        clickCallback = callback;
      },
    };
  },
});

export const windowsNotificationBackend = createWindowsNotificationBackend();
