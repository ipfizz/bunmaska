import { FFIType, JSCallback, type Pointer, ptr } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { reportingThrows } from '../../../common/report-error';
import type { NativeNavigationEvent } from '../native';
import { netErrorOf } from '../webkit-net-errors';
import { wkRelease, wkStringToJs, wkUrlToJs } from './webkit-string';
import { loadOptionalWebKit2, loadWebKit2 } from './webkit2-ffi';

// WKPageNavigationClientV0 (x64): a 16-byte base { int version; padding; const void* }
// followed by 21 function pointers. We wire five and NULL the rest.
const NAV_CLIENT_SIZE = 184;
const NAV_OFF_DID_START = 40; // didStartProvisionalNavigation
const NAV_OFF_DID_FAIL_PROVISIONAL = 56; // didFailProvisionalNavigation (error)
const NAV_OFF_DID_COMMIT = 64; // didCommitNavigation
const NAV_OFF_DID_FINISH = 72; // didFinishNavigation
const NAV_OFF_DID_FAIL = 80; // didFailNavigation (error)

/** A copied `WKStringRef` as a JS string, released; `''` for NULL. */
const takeWkString = (ref: Pointer | null): string => {
  const text = ref !== null ? wkStringToJs(ref) : '';
  wkRelease(ref);
  return text;
};

/** A `WKErrorRef` as Electron's did-fail-load: a Chromium code, the description, the failed URL. */
const failEvent = (errorRef: Pointer | null): NativeNavigationEvent => {
  if (errorRef === null) {
    return { type: 'did-fail-load', errorCode: -1, errorDescription: '', url: '' };
  }
  const wk = loadWebKit2().symbols;
  const detail = loadOptionalWebKit2().errorDetail;
  const domain = takeWkString(detail?.WKErrorCopyDomain(errorRef) ?? null);
  const urlRef = detail?.WKErrorCopyFailingURL(errorRef) ?? null;
  const url = urlRef !== null ? wkUrlToJs(urlRef) : '';
  wkRelease(urlRef);
  return {
    type: 'did-fail-load',
    errorCode: netErrorOf(domain, wk.WKErrorGetErrorCode(errorRef)),
    errorDescription: takeWkString(wk.WKErrorCopyLocalizedDescription(errorRef)),
    url,
  };
};

/** Register the page navigation client; returns its trampolines for D043 retention. */
export const setupNavigationClient = (
  page: Pointer,
  onEvent: (event: NativeNavigationEvent) => void,
): JSCallback[] => {
  const callbacks: JSCallback[] = [];
  // Each event alone: a throwing did-finish-load listener must not drop did-stop-loading.
  const deliver = reportingThrows(onEvent);
  const simple = (...events: readonly NativeNavigationEvent[]): number => {
    const cb = new JSCallback(
      () => {
        for (const event of events) {
          deliver(event);
        }
      },
      { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    );
    if (cb.ptr === null) {
      throw new FFIError('failed to allocate a navigation-client trampoline');
    }
    callbacks.push(cb);
    return cb.ptr;
  };
  const failure = (): number => {
    const cb = new JSCallback(
      reportingThrows((_page: Pointer, _navigation: Pointer, errorRef: Pointer | null) => {
        try {
          deliver(failEvent(errorRef));
        } finally {
          deliver({ type: 'did-stop-loading' });
        }
      }),
      {
        args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
        returns: FFIType.void,
      },
    );
    if (cb.ptr === null) {
      throw new FFIError('failed to allocate a navigation-failure trampoline');
    }
    callbacks.push(cb);
    return cb.ptr;
  };

  const client = new Uint8Array(NAV_CLIENT_SIZE);
  const dv = new DataView(client.buffer);
  dv.setUint32(0, 0, true); // base.version = 0
  dv.setBigUint64(NAV_OFF_DID_START, BigInt(simple({ type: 'did-start-loading' })), true);
  dv.setBigUint64(NAV_OFF_DID_FAIL_PROVISIONAL, BigInt(failure()), true);
  dv.setBigUint64(NAV_OFF_DID_COMMIT, BigInt(simple({ type: 'did-navigate' })), true);
  dv.setBigUint64(
    NAV_OFF_DID_FINISH,
    BigInt(simple({ type: 'did-finish-load' }, { type: 'did-stop-loading' })),
    true,
  );
  dv.setBigUint64(NAV_OFF_DID_FAIL, BigInt(failure()), true);
  loadWebKit2().symbols.WKPageSetPageNavigationClient(page, ptr(client));
  return callbacks;
};
