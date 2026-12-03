import { type CancelableEvent, makeCancelableEvent } from '../../common/cancelable-event';
import { reportCallbackError } from '../../common/report-error';
import type { NativeNavigationEvent } from '../platform/native';
import type { WebContents } from './web-contents';
import { isSameDocument } from './web-contents-load';

/** Electron's routing id for the one frame Bunmaska models, the main frame. */
export const MAIN_FRAME_ROUTING_ID = 1;

/** Electron's navigation `details`: an Event that names the navigation, of the main frame. */
const navigationDetails = (url: string): CancelableEvent =>
  Object.assign(makeCancelableEvent(), {
    url,
    isSameDocument: false,
    isMainFrame: true,
    frame: null,
    initiator: null,
  });

/**
 * Electron's will-navigate for a main-frame navigation the page started; `false` when a listener
 * prevented it. The page's own URL, or a fragment of it, is no new document and is not asked
 * about. A throwing listener lets it go ahead and is reported, as in Electron.
 */
export const allowNavigation = (
  contents: WebContents,
  url: string,
  report: (error: unknown) => void = reportCallbackError,
): boolean => {
  const current = contents.getURL();
  if (url === current || isSameDocument(current, url)) {
    return true;
  }
  const details = navigationDetails(url);
  try {
    contents.emit('will-navigate', details, url, false, true, contents.id, MAIN_FRAME_ROUTING_ID);
  } catch (error) {
    report(error);
  }
  return !details.defaultPrevented;
};

/** Re-emits a main-frame navigation event on `contents` with Electron's arguments. */
export const emitNavigationEvent = (contents: WebContents, event: NativeNavigationEvent): void => {
  if (event.type === 'did-start-navigation') {
    const details = navigationDetails(event.url);
    contents.emit(
      'did-start-navigation',
      details,
      event.url,
      false,
      true,
      contents.id,
      MAIN_FRAME_ROUTING_ID,
    );
  } else if (event.type === 'did-navigate') {
    contents.emit('did-navigate', {}, contents.getURL());
  } else if (event.type === 'did-fail-load') {
    contents.emit(
      'did-fail-load',
      {},
      event.errorCode,
      event.errorDescription,
      event.url === '' ? contents.getURL() : event.url,
      true,
      contents.id,
      MAIN_FRAME_ROUTING_ID,
    );
  } else if (event.type === 'render-process-gone') {
    // WebKit reports neither why the process died nor its exit code.
    contents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 0 });
  } else if (event.type === 'page-title-updated') {
    // '' is a page with no title: Electron's window then keeps the title it has.
    if (event.title !== '') {
      contents.emit('page-title-updated', makeCancelableEvent(), event.title, true);
    }
  } else {
    contents.emit(event.type);
  }
};
