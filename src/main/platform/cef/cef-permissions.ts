import { FFIType, type Pointer } from 'bun:ffi';
import type { NativePermissionRequest } from '../native';
import { uiCallback } from './cef-callback';
import {
  allocImmortal,
  BROWSER,
  callMethod,
  cefLibrary,
  FRAME,
  PERMISSION_CALLBACK,
  PERMISSION_HANDLER,
  readCefString,
  release,
  SIZE,
  setPtr,
  toAddress,
} from './cef-ffi';
import { cefGlue } from './cef-glue';

type Permission = NativePermissionRequest['permission'];
type Decide = (granted: boolean | undefined) => void;
/** A browser's owner, asked once per permission. */
export type PermissionAsk = (request: NativePermissionRequest, decide: Decide) => void;

/** `cef_media_access_permission_types_t`. */
const MEDIA = { audio: 1, video: 2, screen: 4 | 8 } as const;
const CAMERA = 1 << 2;
const MIC = 1 << 12;

/** `cef_permission_request_types_t` bits by Electron's name (its PermissionTypeToString). */
const PROMPTS: ReadonlyArray<readonly [number, Permission]> = [
  [1 << 4, 'clipboard-read'],
  [1 << 5, 'top-level-storage-access'],
  [1 << 8, 'geolocation'],
  [1 << 11, 'idle-detection'],
  [1 << 13, 'midiSysex'],
  [1 << 15, 'notifications'],
  [1 << 16, 'keyboardLock'],
  [1 << 17, 'pointerLock'],
  [1 << 18, 'mediaKeySystem'],
  [1 << 20, 'storage-access'],
  [1 << 23, 'window-management'],
  [1 << 24, 'fileSystem'],
];

const mediaTypes = (video: boolean, audio: boolean): Array<'video' | 'audio'> => [
  ...(video ? ['video' as const] : []),
  ...(audio ? ['audio' as const] : []),
];

/** One request per Electron permission a prompt's bits ask for; bits Electron has no name for ask 'unknown'. */
export const promptRequests = (
  bits: number,
  requestingUrl: string,
  isMainFrame: boolean,
): NativePermissionRequest[] => {
  const types = mediaTypes((bits & CAMERA) !== 0, (bits & MIC) !== 0);
  const named = PROMPTS.filter(([bit]) => (bits & bit) !== 0);
  const unnamed = PROMPTS.reduce((rest, [bit]) => rest & ~bit, bits & ~(CAMERA | MIC));
  return [
    ...(types.length > 0
      ? [{ permission: 'media' as const, requestingUrl, isMainFrame, mediaTypes: types }]
      : []),
    ...named.map(([, permission]) => ({ permission, requestingUrl, isMainFrame })),
    ...(unnamed !== 0 ? [{ permission: 'unknown' as const, requestingUrl, isMainFrame }] : []),
  ];
};

/** A getUserMedia or getDisplayMedia request's bits as Electron's requests. */
export const mediaRequests = (
  bits: number,
  requestingUrl: string,
  isMainFrame: boolean,
): NativePermissionRequest[] => {
  const types = mediaTypes((bits & MEDIA.video) !== 0, (bits & MEDIA.audio) !== 0);
  return [
    ...(types.length > 0
      ? [{ permission: 'media' as const, requestingUrl, isMainFrame, mediaTypes: types }]
      : []),
    ...((bits & MEDIA.screen) !== 0
      ? [{ permission: 'display-capture' as const, requestingUrl, isMainFrame }]
      : []),
  ];
};

/**
 * Asks about each request; `answer` runs once, granting only when every one was granted, since a
 * CEF prompt has one result. No decision (`undefined`) grants: Blink shows no prompt of its own,
 * and Electron grants what no handler decides.
 */
export const decideAll = (
  requests: readonly NativePermissionRequest[],
  ask: PermissionAsk,
  answer: (granted: boolean) => void,
): void => {
  let waiting = requests.length;
  let answered = false;
  const finish = (granted: boolean): void => {
    if (!answered) {
      answered = true;
      answer(granted);
    }
  };
  if (waiting === 0) {
    finish(true);
  }
  for (const request of requests) {
    let decided = false;
    ask(request, (granted) => {
      if (decided) {
        return;
      }
      decided = true;
      if (granted === false) {
        finish(false);
      } else {
        waiting -= 1;
        if (waiting === 0) {
          finish(true);
        }
      }
    });
  }
};

const frameUrl = (frame: number): string => {
  const url = toAddress(callMethod(frame, FRAME.getUrl, [], FFIType.ptr));
  const text = readCefString(url);
  if (url !== 0) {
    cefLibrary().symbols.cef_string_userfree_utf16_free(url as Pointer);
  }
  return text;
};

const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : '');

/** Continues a CEF permission callback with `value`, then drops our reference to it. */
const cont = (callback: number, type: FFIType, value: number): void => {
  callMethod(callback, PERMISSION_CALLBACK.cont, [type], FFIType.void, value);
  release(callback);
};

const ACCEPT = 0;
const DENY = 1;

/**
 * The client's `cef_permission_handler_t`. Without one, Alloy style denies media and ignores every
 * other prompt, where Electron grants; `askFor` returns `undefined` for a browser bunmaska does
 * not own, which keeps CEF's default. UI thread.
 */
export const buildPermissionHandler = (askFor: (browser: number) => PermissionAsk | undefined) => {
  const handler = allocImmortal(SIZE.permissionHandler);
  cefGlue().initBase(handler.at, SIZE.permissionHandler);
  const P = FFIType.ptr;
  setPtr(
    handler.buf,
    PERMISSION_HANDLER.onRequestMediaAccessPermission,
    uiCallback(
      'on_request_media_access_permission',
      [P, P, P, P, FFIType.u32, P],
      FFIType.i32,
      (_self, browser, frame, _origin, bits, callback) => {
        const url = frameUrl(frame);
        const main = Number(callMethod(frame, FRAME.isMain, [], FFIType.i32)) === 1;
        release(frame);
        const ask = askFor(browser);
        if (ask === undefined) {
          release(callback);
          return 0;
        }
        // getUserMedia needs exactly the requested bits back, or none.
        decideAll(mediaRequests(bits, url, main), ask, (granted) =>
          cont(callback, FFIType.u32, granted ? bits : 0),
        );
        return 1;
      },
    ),
  );
  setPtr(
    handler.buf,
    PERMISSION_HANDLER.onShowPermissionPrompt,
    uiCallback(
      'on_show_permission_prompt',
      [P, P, FFIType.u64, P, FFIType.u32, P],
      FFIType.i32,
      (_self, browser, _promptId, origin, bits, callback) => {
        const requesting = readCefString(origin);
        const mainFrame = toAddress(callMethod(browser, BROWSER.getMainFrame, [], FFIType.ptr));
        const main = originOf(frameUrl(mainFrame)) === originOf(requesting);
        release(mainFrame);
        const ask = askFor(browser);
        if (ask === undefined) {
          release(callback);
          return 0;
        }
        decideAll(promptRequests(bits, requesting, main), ask, (granted) =>
          cont(callback, FFIType.i32, granted ? ACCEPT : DENY),
        );
        return 1;
      },
    ),
  );
  return handler.at;
};
