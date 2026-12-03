import { FFIType, JSCallback, type Pointer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { reportingThrows } from '../../../common/report-error';
import { wkRelease, wkString, wkStringToJs } from './webkit-string';
import { loadWebKit2, WK_INJECT_AT_DOCUMENT_START } from './webkit2-ffi';

// The C API has no named content world (D043), so every injected script and message handler
// lives in the PAGE world.

type ScriptMessageApi = Pick<
  ReturnType<typeof loadWebKit2>['symbols'],
  | 'WKScriptMessageGetBody'
  | 'WKScriptMessageGetFrameInfo'
  | 'WKFrameInfoGetIsMainFrame'
  | 'WKGetTypeID'
  | 'WKStringGetTypeID'
  | 'WKCompletionListenerComplete'
>;

/** Forward a main-frame script message's string body to `onMessage`, then complete its reply. */
export const deliverScriptMessage = (
  message: Pointer,
  listener: Pointer | null,
  onMessage: (body: string) => void,
  wk: ScriptMessageApi = loadWebKit2().symbols,
  readString: (ref: Pointer) => string = wkStringToJs,
): void => {
  try {
    // The handlers live in the page world, so any iframe could post to the bridge.
    if (!wk.WKFrameInfoGetIsMainFrame(wk.WKScriptMessageGetFrameInfo(message))) {
      return;
    }
    const body = wk.WKScriptMessageGetBody(message);
    // Any page script can post a number/bool/object; reading that as a WKString faults the process.
    if (body !== null && wk.WKGetTypeID(body) === wk.WKStringGetTypeID()) {
      onMessage(readString(body));
    }
  } finally {
    // An unanswered reply pins the posting document's global object in the WebContent process.
    if (listener !== null) {
      wk.WKCompletionListenerComplete(listener, null);
    }
  }
};

export interface ScriptMessageHandler {
  readonly name: string;
  readonly onMessage: (body: string) => void;
}

/**
 * A user content controller with `userScripts` at document start and a handler per name that
 * hands each message to `deliver`; the trampolines are returned for D043 retention.
 */
export const createUserContent = (
  userScripts: readonly string[],
  handlerNames: readonly string[],
  deliver: (name: string, body: string) => void,
): { readonly controller: Pointer; readonly callbacks: JSCallback[] } => {
  const s = loadWebKit2().symbols;
  const controller = s.WKUserContentControllerCreate();
  if (controller === null) {
    throw new FFIError('WKUserContentControllerCreate returned NULL');
  }
  const callbacks: JSCallback[] = [];
  for (const name of handlerNames) {
    const callback = new JSCallback(
      reportingThrows((messageRef: Pointer, listenerRef: Pointer | null) =>
        deliverScriptMessage(messageRef, listenerRef, (body) => deliver(name, body), s),
      ),
      { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    );
    if (callback.ptr === null) {
      throw new FFIError(`failed to allocate the '${name}' message-handler trampoline`);
    }
    const nameRef = wkString(name);
    s.WKUserContentControllerAddScriptMessageHandler(controller, nameRef, callback.ptr, null);
    wkRelease(nameRef);
    callbacks.push(callback);
  }
  // Main frame only: with no isolated world, an iframe must never get the bridge.
  for (const source of userScripts) {
    const sourceRef = wkString(source);
    const userScript = s.WKUserScriptCreateWithSource(sourceRef, WK_INJECT_AT_DOCUMENT_START, 1);
    wkRelease(sourceRef);
    if (userScript !== null) {
      s.WKUserContentControllerAddUserScript(controller, userScript);
      wkRelease(userScript);
    }
  }
  return { controller, callbacks };
};
