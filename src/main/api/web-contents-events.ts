import { makeCancelableEvent } from '../../common/cancelable-event';
import type { NativeNavigationEvent } from '../platform/native';
import type { WebContents } from './web-contents';

/** Electron's routing id for the one frame Bunmaska models, the main frame. */
export const MAIN_FRAME_ROUTING_ID = 1;

/** Re-emits a main-frame navigation event on `contents` with Electron's arguments. */
export const emitNavigationEvent = (contents: WebContents, event: NativeNavigationEvent): void => {
  if (event.type === 'did-navigate') {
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
  } else if (event.type === 'page-title-updated') {
    // '' is a page with no title: Electron's window then keeps the title it has.
    if (event.title !== '') {
      contents.emit('page-title-updated', makeCancelableEvent(), event.title, true);
    }
  } else {
    contents.emit(event.type);
  }
};
