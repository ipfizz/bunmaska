import { FFIType, JSCallback, type Pointer, ptr } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { reportingThrows } from '../../../common/report-error';
import { wkRelease, wkStringToJs } from './webkit-string';
import { loadOptionalWebKit2, loadWebKit2 } from './webkit2-ffi';

// WKPageStateClientV0 (x64): a 16-byte base { int version; const void* clientInfo } then 21
// `void (*)(const void* clientInfo)`; didChangeTitle is the fourth. Unverified on Windows.
const STATE_CLIENT_SIZE = 184;
const STATE_OFF_DID_CHANGE_TITLE = 40;

/** The page's title, `''` if it has none. */
export const copyPageTitle = (page: Pointer): string => {
  const titleRef = loadWebKit2().symbols.WKPageCopyTitle(page);
  if (titleRef === null) {
    return '';
  }
  const title = wkStringToJs(titleRef);
  wkRelease(titleRef);
  return title;
};

/**
 * Calls `onTitle` when the page's title changes, through the page state client where this build
 * exports it; returns its trampolines for D043 retention (none without the client).
 */
export const setupTitleClient = (page: Pointer, onTitle: (title: string) => void): JSCallback[] => {
  const setClient = loadOptionalWebKit2().pageState?.WKPageSetPageStateClient;
  if (setClient === undefined) {
    return [];
  }
  let last = copyPageTitle(page);
  // Reported only on a real change, so a misplaced slot cannot invent titles.
  const callback = new JSCallback(
    reportingThrows(() => {
      const title = copyPageTitle(page);
      if (title !== last) {
        last = title;
        onTitle(title);
      }
    }),
    { args: [FFIType.ptr], returns: FFIType.void },
  );
  if (callback.ptr === null) {
    throw new FFIError('failed to allocate the page state trampoline');
  }
  const client = new Uint8Array(STATE_CLIENT_SIZE);
  const view = new DataView(client.buffer);
  view.setUint32(0, 0, true);
  view.setBigUint64(STATE_OFF_DID_CHANGE_TITLE, BigInt(callback.ptr), true);
  setClient(page, ptr(client));
  return [callback];
};

/** Detaches the page state client; first in teardown, as the navigation client (D043). */
export const clearTitleClient = (page: Pointer): void => {
  loadOptionalWebKit2().pageState?.WKPageSetPageStateClient(page, null);
};
