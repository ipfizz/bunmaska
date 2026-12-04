import { FFIError } from '../../../common/errors';
import { withDeadline } from '../deadline';
import { runAsyncReady } from './gasync';
import { loadWebKitSessionFFI } from './webkit-session-ffi';

const CLEAR_TIMEOUT_MS = 15_000;
/**
 * Every `WebKitWebsiteDataTypes` bit, never a header's `ALL`: the system WebKitGTK outgrows it
 * (FILE_SYSTEM is 1 << 12 since 2.56), and WebKit ignores the bits it does not define.
 */
export const CLEAR_ALL_WEBSITE_DATA = 0xffff_ffff;

/** Clears every website-data type the default network session holds. */
export const linuxClearStorageData = (): Promise<void> => {
  const wk = loadWebKitSessionFFI().symbols;
  const session = wk.webkit_network_session_get_default();
  if (session === null) {
    return Promise.reject(new FFIError('webkit_network_session_get_default returned null'));
  }
  const manager = wk.webkit_network_session_get_website_data_manager(session);
  if (manager === null) {
    return Promise.reject(
      new FFIError('webkit_network_session_get_website_data_manager returned null'),
    );
  }
  return withDeadline(
    runAsyncReady(
      (cb) =>
        wk.webkit_website_data_manager_clear(manager, CLEAR_ALL_WEBSITE_DATA, 0n, null, cb, null),
      (result) => {
        if (wk.webkit_website_data_manager_clear_finish(manager, result, null) === 0) {
          throw new Error('webkit_website_data_manager_clear failed');
        }
      },
    ),
    CLEAR_TIMEOUT_MS,
    'session.clearStorageData',
  );
};
