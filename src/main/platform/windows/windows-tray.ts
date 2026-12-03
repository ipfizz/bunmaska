import { ptr, read } from 'bun:ffi';
import type { TrayBackend, TrayInstance } from '../services';
import { wstr } from './win32';
import { loadUser32 } from './win32-ffi';
import { GDIP_OK, loadGdiplus } from './win32-gdiplus-ffi';
import { loadShell32, notifyIconIdentifier } from './win32-shell-ffi';
import { dipRectOf } from './windows-screen';
import { windowsMenuRealizer } from './windows-menu';
import { windowsNativeImageBackend } from './windows-native-image';
import { createNotifyIcon, stockAppIcon } from './windows-notify-icon';

/** The tray icon's callback message to its hidden message window (WM_APP range). */
export const WM_TRAYICON = 0x8000 + 1;

const IMAGE_ICON = 1;
const LR_LOADFROMFILE = 0x0010;
const LR_DEFAULTSIZE = 0x0040;

/** A left mouse button release over the tray icon (the activation gesture). */
const WM_LBUTTONUP = 0x0202;
const WM_RBUTTONUP = 0x0205;
const WM_NULL = 0x0000;
const TPM_RIGHTBUTTON = 0x0002;
const TPM_RETURNCMD = 0x0100;

let taskbarCreated: number | undefined;

/** Broadcast when explorer.exe (re)starts; every tray icon must then be added again. */
const taskbarCreatedMessage = (): number => {
  taskbarCreated ??= loadUser32().symbols.RegisterWindowMessageW(wstr('TaskbarCreated'));
  return taskbarCreated;
};

/** A left click on icon `uid`: `wParam` is the icon id, LOWORD(lParam) the mouse event. Pure. */
export const isTrayActivation = (
  message: number,
  wParam: number,
  lParam: number,
  uid: number,
): boolean => message === WM_TRAYICON && wParam === uid && (lParam & 0xffff) === WM_LBUTTONUP;

export const isTrayContextMenu = (
  message: number,
  wParam: number,
  lParam: number,
  uid: number,
): boolean => message === WM_TRAYICON && wParam === uid && (lParam & 0xffff) === WM_RBUTTONUP;

/** The user32 calls a tray menu makes. */
type TrayMenuApi = Pick<
  ReturnType<typeof loadUser32>['symbols'],
  'GetCursorPos' | 'SetForegroundWindow' | 'TrackPopupMenu' | 'PostMessageW' | 'DestroyMenu'
>;

/**
 * Shows `menu` at the cursor for the icon's window, destroys it and returns the chosen command (0
 * for none). TrackPopupMenu's rule for notification icons: without the foreground, an outside
 * click never closes the menu (its modal loop holds Bun until then), and the WM_NULL after it
 * keeps the next right-click's menu from vanishing at once.
 */
export const trackTrayMenu = (user32: TrayMenuApi, hwnd: bigint, menu: bigint): number => {
  const point = new Int32Array(2);
  user32.GetCursorPos(point);
  user32.SetForegroundWindow(hwnd);
  try {
    const [x = 0, y = 0] = point;
    return user32.TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, x, y, 0, hwnd, null);
  } finally {
    user32.PostMessageW(hwnd, WM_NULL, 0n, 0n);
    user32.DestroyMenu(menu);
  }
};

/** An HICON plus whether we own it (the stock default icon is shared and never destroyed). */
type TrayIcon = { readonly handle: bigint; readonly owned: boolean };

/** Load `path` as the tray icon: `.ico` natively, PNG and friends via GDI+, else the default. */
export const loadTrayIcon = (path: string): TrayIcon => {
  const user32 = loadUser32().symbols;
  const nameBuf = wstr(path);
  const ico = user32.LoadImageW(
    0n,
    ptr(nameBuf),
    IMAGE_ICON,
    0,
    0,
    LR_LOADFROMFILE | LR_DEFAULTSIZE,
  );
  if (ico !== 0n) {
    return { handle: ico, owned: true };
  }
  const image = windowsNativeImageBackend.decode(path);
  if (!image.empty) {
    const gdip = loadGdiplus().symbols;
    const out = new Uint8Array(8);
    const outPtr = ptr(out);
    const status = gdip.GdipCreateHICONFromBitmap(image.handle, outPtr);
    gdip.GdipDisposeImage(image.handle);
    const hIcon = status === GDIP_OK ? read.u64(outPtr, 0) : 0n;
    if (hIcon !== 0n) {
      return { handle: hIcon, owned: true };
    }
  }
  return { handle: stockAppIcon(), owned: false };
};

const releaseIcon = (icon: TrayIcon): void => {
  if (icon.owned) {
    loadUser32().symbols.DestroyIcon(icon.handle);
  }
};

/** A tray menu belongs to no window, so its window roles act on none. */
const NO_MENU_WINDOW = { setMenuBar: () => undefined, performWindowAction: () => undefined };

export const windowsTrayBackend: TrayBackend = {
  create(image: string): TrayInstance {
    let clickCallback: (() => void) | undefined;
    let contextMenu: { realize(): bigint } | null = null;
    let trayIcon = loadTrayIcon(image);
    let toolTip = '';
    let destroyed = false;

    const popupContextMenu = (): void => {
      if (contextMenu === null) {
        return;
      }
      const command = trackTrayMenu(loadUser32().symbols, icon.hwnd, contextMenu.realize());
      if (command !== 0) {
        windowsMenuRealizer.dispatchMenuCommand(command, NO_MENU_WINDOW);
      }
    };

    const readdMessage = taskbarCreatedMessage();
    const content = () => ({ hIcon: trayIcon.handle, tip: toolTip });
    const icon = createNotifyIcon(WM_TRAYICON, (message, wParam, lParam) => {
      if (isTrayActivation(message, Number(wParam), Number(lParam), icon.uid)) {
        clickCallback?.();
      } else if (isTrayContextMenu(message, Number(wParam), Number(lParam), icon.uid)) {
        popupContextMenu();
      } else if (message === readdMessage && readdMessage !== 0 && !destroyed) {
        icon.add(content());
      }
    });
    icon.add(content());

    return {
      setToolTip(value: string): void {
        toolTip = value;
        icon.modify(content());
      },
      setTitle(): void {
        // The Windows tray has no inline title text (a macOS NSStatusItem feature).
      },
      setImage(path: string): void {
        const previous = trayIcon;
        trayIcon = loadTrayIcon(path);
        icon.modify(content());
        releaseIcon(previous);
      },
      setContextMenu(menu): void {
        contextMenu = menu;
      },
      onClick(callback: () => void): void {
        clickCallback = callback;
      },
      getBounds() {
        const rect = new Int32Array(4); // RECT: left, top, right, bottom
        const id = notifyIconIdentifier(icon.hwnd, icon.uid);
        if (loadShell32().symbols.Shell_NotifyIconGetRect(id, rect) !== 0) {
          return { x: 0, y: 0, width: 0, height: 0 };
        }
        const [left = 0, top = 0, right = 0, bottom = 0] = rect;
        return dipRectOf({ x: left, y: top, width: right - left, height: bottom - top });
      },
      destroy(): void {
        if (destroyed) {
          return;
        }
        destroyed = true;
        icon.remove();
        releaseIcon(trayIcon);
      },
      isDestroyed(): boolean {
        return destroyed;
      },
    };
  },
};
