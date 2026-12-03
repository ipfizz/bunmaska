import type { Pointer } from 'bun:ffi';
import { wideAt, wstr } from './win32';
import { WM_SETTINGCHANGE } from './win32-constants';
import { HKEY_CURRENT_USER, loadAdvapi32, RRF_RT_REG_DWORD } from './win32-registry-ffi';
import { createMessageWindow } from './windows-message-window';

const PERSONALIZE_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
const APPS_USE_LIGHT_THEME = 'AppsUseLightTheme';
/** The `lParam` Windows sends with WM_SETTINGCHANGE when the user switches light and dark. */
const COLOR_SET = 'ImmersiveColorSet';

/** A `REG_DWORD` under `HKEY_CURRENT_USER`, or `undefined` if absent or not a DWORD. */
export const readRegistryDwordCurrentUser = (subkey: string, value: string): number | undefined => {
  const data = new Uint32Array(1);
  const size = new Uint32Array([data.byteLength]);
  const rc = loadAdvapi32().symbols.RegGetValueW(
    HKEY_CURRENT_USER,
    wstr(subkey),
    wstr(value),
    RRF_RT_REG_DWORD,
    null,
    data,
    size,
  );
  return rc === 0 ? data[0] : undefined;
};

/** `AppsUseLightTheme === 0`; an absent value (the default was never changed) reads as light. */
export const windowsShouldUseDarkColors = (): boolean =>
  readRegistryDwordCurrentUser(PERSONALIZE_KEY, APPS_USE_LIGHT_THEME) === 0;

/** Whether a window message is the light/dark switch; `lParam` is a setting's name or NULL. */
export const isColorSetChange = (message: number, lParam: bigint): boolean =>
  message === WM_SETTINGCHANGE &&
  lParam !== 0n &&
  wideAt(Number(lParam) as Pointer, COLOR_SET.length + 1) === COLOR_SET;

/** Calls `onChange` on each light/dark switch, for the process lifetime. */
export const windowsObserveAppearanceChange = (onChange: () => void): void => {
  createMessageWindow((message, _wParam, lParam) => {
    if (isColorSetChange(message, lParam)) {
      onChange();
    }
  });
};
