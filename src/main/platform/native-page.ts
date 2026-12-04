// What a page sends a backend through the seam (D024): scheme requests, permission prompts and
// synthetic input. Re-exported by native.ts, the seam's one import path.

/** A request to a `protocol.handle` scheme, as the engine sent it. */
export type NativeProtocolRequest = {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Absent when the request has none. */
  readonly body?: Uint8Array;
};

export type BuiltProtocolResponse = {
  readonly status: number;
  /** Lowercase names; `content-type` always present. */
  readonly headers: Readonly<Record<string, string>>;
  readonly bytes: Uint8Array;
  /** The `content-type` value, for engines that take it apart from the headers. */
  readonly mimeType: string;
};

/** The `protocol.handle` schemes at window creation, served through `dispatch`. */
export type NativeProtocol = {
  readonly schemes: readonly string[];
  /** Never rejects; `undefined` fails the request with a network error. A backend answers later. */
  readonly dispatch: (request: NativeProtocolRequest) => Promise<BuiltProtocolResponse | undefined>;
};

/** A page asking for something the engine gates, in Electron's permission names. */
export type NativePermissionRequest = {
  readonly permission:
    | 'media'
    | 'display-capture'
    | 'geolocation'
    | 'notifications'
    | 'clipboard-read'
    | 'midiSysex'
    | 'pointerLock'
    | 'keyboardLock'
    | 'idle-detection'
    | 'window-management'
    | 'storage-access'
    | 'top-level-storage-access'
    | 'fileSystem'
    | 'mediaKeySystem'
    | 'unknown';
  readonly requestingUrl: string;
  readonly isMainFrame: boolean;
  readonly mediaTypes?: ReadonlyArray<'video' | 'audio'>;
};

export type MouseButton = 'left' | 'middle' | 'right';

/** Electron's `MouseInputEvent` subset; logical pixels from the web view's top-left. */
export type MouseInputEvent = {
  readonly type: 'mouseDown' | 'mouseUp' | 'mouseMove';
  readonly x: number;
  readonly y: number;
  /** Default `left`; ignored for `mouseMove`. */
  readonly button?: MouseButton;
};

/** Electron's `KeyboardInputEvent` subset; `keyCode` is an accelerator key (`'a'`, `'Enter'`). */
export type KeyboardInputEvent = {
  readonly type: 'keyDown' | 'keyUp' | 'char';
  readonly keyCode: string;
};

export type NativeInputEvent = MouseInputEvent | KeyboardInputEvent;
