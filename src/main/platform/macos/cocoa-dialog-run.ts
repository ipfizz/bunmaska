import { FFIType } from 'bun:ffi';
import type { MessageBoxResult, MessageBoxSpec, OpenDialogSpec, SaveDialogSpec } from '../services';
import { makeOneShotBlock } from './cocoa-block';
import { buildAlert, buildOpenPanel, buildSavePanel, isCheckboxChecked } from './cocoa-dialog';
import { nsStringToString } from './cocoa-foundation';
import {
  msgSendI64,
  msgSendPtr,
  msgSendPtrPtr,
  msgSendReturnsI64,
  msgSendReturnsU8,
} from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import type { Handle } from './objc';

// runModal and runModalForWindow: block Bun's loop until answered (D040's accepted class), so only
// the *Sync forms and a box without a window use them; the Promise forms use completion Blocks.

const NS_MODAL_RESPONSE_OK = 1n;
/** `NSAlertFirstButtonReturn`; subsequent buttons are this + index. */
const NS_ALERT_FIRST_BUTTON_RETURN = 1000n;

const sel = (name: string): Handle => cocoa().selectors.get(name);

const release = (object: Handle): void => {
  cocoa().msgSend(object, sel('release'));
};

/**
 * Whether `window` can hold a sheet. A hidden or minimized window's sheet could never be answered
 * (a `show: false` window waiting for ready-to-show), so there a dialog runs app-modal, as
 * Electron's do (electron#22671).
 */
export const canHoldSheet = (window: Handle): boolean =>
  window !== 0n &&
  msgSendReturnsU8(window, sel('isVisible')) === 1 &&
  msgSendReturnsU8(window, sel('isMiniaturized')) === 0;

/** Attach `sheet` to `window`; `onEnd` gets its response. The caller keeps `sheet` alive until then. */
export const beginSheet = (
  sheet: Handle,
  window: Handle,
  onEnd: (response: bigint) => void,
): void => {
  const done = makeOneShotBlock((response) => onEnd(BigInt(response ?? 0)), [FFIType.i64]);
  msgSendPtrPtr(sheet, sel('beginSheetModalForWindow:completionHandler:'), window, done);
};

/** Block until `sheet` is answered: as a sheet on `window` when it can hold one, else app-modal. */
const runBlocking = (sheet: Handle, window: Handle): bigint => {
  if (!canHoldSheet(window)) {
    return msgSendReturnsI64(sheet, sel('runModal'));
  }
  // Electron's *Sync forms: the sheet's end stops the modal loop run on its window.
  const app = cocoa().msgSend(cocoa().classes.get('NSApplication'), sel('sharedApplication'));
  beginSheet(sheet, window, (response) => {
    msgSendI64(app, sel('stopModalWithCode:'), response);
  });
  return BigInt.asIntN(64, msgSendPtr(app, sel('runModalForWindow:'), window));
};

/**
 * Show `sheet` (+1, consumed) as a sheet on `window` when it can hold one, else `modal` (blocking)
 * or modeless, and resolve with `read(response)`, read while the sheet is still alive.
 */
const runAsync = <T>(
  sheet: Handle,
  window: Handle,
  detached: 'modal' | 'modeless',
  read: (response: bigint) => T,
): Promise<T> =>
  new Promise((resolve) => {
    const finish = (response: bigint): void => {
      resolve(read(response));
      // AppKit is still inside the sheet's own method here; release on a later tick.
      setTimeout(() => release(sheet), 0);
    };
    if (canHoldSheet(window)) {
      beginSheet(sheet, window, finish);
    } else if (detached === 'modeless') {
      const done = makeOneShotBlock((response) => finish(BigInt(response ?? 0)), [FFIType.i64]);
      msgSendPtr(sheet, sel('beginWithCompletionHandler:'), done);
    } else {
      finish(msgSendReturnsI64(sheet, sel('runModal')));
    }
  });

/** The clicked button's index; a sheet ended by an aborted signal answers like Esc. */
const buttonIndex = (spec: MessageBoxSpec, response: bigint): number => {
  const index = Number(response - NS_ALERT_FIRST_BUTTON_RETURN);
  return index >= 0 && index < Math.max(spec.buttons.length, 1) ? index : spec.cancelId;
};

/** Without a window it runs app-modal, as Electron's does, so `signal` cannot end it. */
export const showMessageBox = (spec: MessageBoxSpec): Promise<MessageBoxResult> => {
  const alert = buildAlert(spec);
  const window = spec.parentWindow ?? 0n;
  const end = (): void => {
    msgSendPtr(window, sel('endSheet:'), cocoa().msgSend(alert, sel('window')));
  };
  if (canHoldSheet(window)) {
    spec.signal?.addEventListener('abort', end, { once: true });
  }
  return runAsync(alert, window, 'modal', (response) => {
    spec.signal?.removeEventListener('abort', end);
    return { response: buttonIndex(spec, response), checkboxChecked: isCheckboxChecked(alert) };
  });
};

export const showMessageBoxSync = (spec: MessageBoxSpec): number => {
  const alert = buildAlert(spec);
  try {
    return buttonIndex(spec, runBlocking(alert, spec.parentWindow ?? 0n));
  } finally {
    setTimeout(() => release(alert), 0);
  }
};

const readPanelURLs = (panel: Handle): string[] => {
  const rt = cocoa();
  const urls = rt.msgSend(panel, sel('URLs'));
  const count = Number(msgSendReturnsI64(urls, sel('count')));
  const paths: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const url = msgSendI64(urls, sel('objectAtIndex:'), BigInt(i));
    paths.push(nsStringToString(rt.msgSend(url, sel('path'))));
  }
  return paths;
};

const readPanelURL = (panel: Handle): string =>
  nsStringToString(cocoa().msgSend(cocoa().msgSend(panel, sel('URL')), sel('path')));

const retained = (panel: Handle): Handle => cocoa().msgSend(panel, sel('retain'));

/** Without a window the panel is modeless, as Electron's is, so Bun's loop keeps running. */
export const showOpenDialog = (spec: OpenDialogSpec): Promise<string[]> => {
  const panel = retained(buildOpenPanel(spec));
  return runAsync(panel, spec.parentWindow ?? 0n, 'modeless', (response) =>
    response === NS_MODAL_RESPONSE_OK ? readPanelURLs(panel) : [],
  );
};

export const showOpenDialogSync = (spec: OpenDialogSpec): string[] => {
  const panel = buildOpenPanel(spec);
  return runBlocking(panel, spec.parentWindow ?? 0n) === NS_MODAL_RESPONSE_OK
    ? readPanelURLs(panel)
    : [];
};

export const showSaveDialog = (spec: SaveDialogSpec): Promise<string> => {
  const panel = retained(buildSavePanel(spec));
  return runAsync(panel, spec.parentWindow ?? 0n, 'modeless', (response) =>
    response === NS_MODAL_RESPONSE_OK ? readPanelURL(panel) : '',
  );
};

export const showSaveDialogSync = (spec: SaveDialogSpec): string => {
  const panel = buildSavePanel(spec);
  return runBlocking(panel, spec.parentWindow ?? 0n) === NS_MODAL_RESPONSE_OK
    ? readPanelURL(panel)
    : '';
};
