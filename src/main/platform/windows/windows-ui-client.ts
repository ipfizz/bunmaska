import { FFIType, JSCallback, type Pointer, ptr } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { createLogger } from '../../../common/logger';
import { reportingThrows } from '../../../common/report-error';
import { wkRelease, wkUrlToJs } from './webkit-string';
import { loadOptionalWebKit2 } from './webkit2-ffi';

const log = createLogger('windows-ui-client');

// WKPageUIClientV6 (x64): a 16-byte base { int version; const void* clientInfo } then 62
// function pointers; `close` is V0's third, `createNewPage` V6's first. Unverified on Windows.
const UI_CLIENT_VERSION = 6;
const UI_CLIENT_SIZE = 512;
const UI_OFF_CLOSE = 32;
const UI_OFF_CREATE_NEW_PAGE = 472;

/** What the process-lifetime trampolines call; emptied on dispose (D043). */
export type UIClientSinks = {
  /** The page called `window.close()` and WebKit allowed it. */
  close: (() => void) | undefined;
  /** The page's window.open: the popup's page, built from `configuration`, or NULL. */
  createNewPage: ((configuration: Pointer, url: string) => Pointer | null) | undefined;
};

type UIClientApi = NonNullable<ReturnType<typeof loadOptionalWebKit2>['uiClient']>;

const requestedUrl = (ui: UIClientApi, action: Pointer | null): string => {
  const request = action === null ? null : ui.WKNavigationActionCopyRequest(action);
  const urlRef = request === null ? null : ui.WKURLRequestCopyURL(request);
  const url = urlRef === null ? '' : wkUrlToJs(urlRef);
  wkRelease(urlRef);
  wkRelease(request);
  return url;
};

let warned = false;

/** Registers the page UI client where this build exports it; returns its trampolines (D043). */
export const setupUIClient = (page: Pointer, sinks: UIClientSinks): JSCallback[] => {
  const ui = loadOptionalWebKit2().uiClient;
  if (ui === undefined) {
    if (!warned) {
      warned = true;
      log.warn(
        "this WebKit has no page UI client: window.open and the page's window.close() do nothing",
      );
    }
    return [];
  }
  const close = new JSCallback(
    reportingThrows(() => sinks.close?.()),
    {
      args: [FFIType.ptr, FFIType.ptr],
      returns: FFIType.void,
    },
  );
  // WebKit adopts the page returned, so it goes back +1; a throw must never unwind into WebKit.
  const createNewPage = new JSCallback(
    (_page: Pointer, configuration: Pointer, action: Pointer | null): Pointer | null => {
      try {
        const popup = sinks.createNewPage?.(configuration, requestedUrl(ui, action)) ?? null;
        return popup === null ? null : ui.WKRetain(popup);
      } catch (error) {
        log.error('window.open failed', error);
        return null;
      }
    },
    {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.ptr,
    },
  );
  if (close.ptr === null || createNewPage.ptr === null) {
    throw new FFIError('failed to allocate the page UI client trampolines');
  }
  const client = new Uint8Array(UI_CLIENT_SIZE);
  const view = new DataView(client.buffer);
  view.setUint32(0, UI_CLIENT_VERSION, true);
  view.setBigUint64(UI_OFF_CLOSE, BigInt(close.ptr), true);
  view.setBigUint64(UI_OFF_CREATE_NEW_PAGE, BigInt(createNewPage.ptr), true);
  ui.WKPageSetPageUIClient(page, ptr(client));
  return [close, createNewPage];
};

/** Detaches the page UI client; first in teardown, as the navigation client (D043). */
export const clearUIClient = (page: Pointer): void => {
  loadOptionalWebKit2().uiClient?.WKPageSetPageUIClient(page, null);
};
