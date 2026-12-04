// No BrowserWindow import: windows read the session at construction (a cycle otherwise).
import { EventEmitter } from 'node:events';
import { isAbsolute } from 'node:path';
import { InvalidArgumentError, UnsupportedPlatformError } from '../../common/errors';
import { reportCallbackError } from '../../common/report-error';
import { unsupportedMember, warnInert } from '../member-shims';
import { app } from './app';
import { service } from '../platform/index';
import { ensureNativeStarted } from '../bootstrap';
import {
  type Cookie,
  type CookieFilter,
  type CookieSetDetails,
  cookieFromSetDetails,
} from '../../common/cookie-util';
import type { NativePermissionRequest } from '../platform/native';
import type { SessionBackend } from '../platform/services';
import type { WebContents } from './web-contents';

const { get: getBackend, setForTesting } = service('session');

let fakeInstalled = false;
/** @internal */
export const setSessionBackendForTesting = (fake: SessionBackend | undefined): void => {
  fakeInstalled = fake !== undefined;
  setForTesting(fake);
};

/**
 * Completion handlers arrive on the run-loop pump, so a call before start would hang to its
 * timeout. A fake backend has no pump, and unit tests must never need a display.
 */
const ensureStarted = (): void => {
  if (!fakeInstalled) {
    ensureNativeStarted();
  }
};

/** Electron's `session.cookies` subset; every method rejects on Windows (no WinCairo API). */
export class Cookies extends EventEmitter {
  /** All cookies when `filter` is omitted. */
  get(filter: CookieFilter = {}): Promise<Cookie[]> {
    ensureStarted();
    return getBackend().getCookies(filter);
  }

  /** Domain and path derive from `details.url`; an explicit `domain` is dot-prefixed. */
  async set(details: CookieSetDetails): Promise<void> {
    if (typeof details.url !== 'string' || details.url === '') {
      throw new InvalidArgumentError('cookies.set requires a url');
    }
    ensureStarted();
    return getBackend().setCookie(cookieFromSetDetails(details));
  }

  /** Deletes every cookie named `name` that would be sent to `url`, `secure` aside. */
  async remove(url: string, name: string): Promise<void> {
    if (typeof url !== 'string' || url === '') {
      throw new InvalidArgumentError('cookies.remove requires a url');
    }
    if (typeof name !== 'string' || name === '') {
      throw new InvalidArgumentError('cookies.remove requires a cookie name');
    }
    ensureStarted();
    return getBackend().removeCookie(url, name);
  }

  /** Resolves at once: WebKit writes cookies to disk itself. */
  flushStore(): Promise<void> {
    return Promise.resolve();
  }
}

/** Electron's permission names. */
export type Permission =
  | 'clipboard-read'
  | 'clipboard-sanitized-write'
  | 'display-capture'
  | 'fullscreen'
  | 'geolocation'
  | 'idle-detection'
  | 'media'
  | 'mediaKeySystem'
  | 'midi'
  | 'midiSysex'
  | 'notifications'
  | 'pointerLock'
  | 'keyboardLock'
  | 'openExternal'
  | 'speaker-selection'
  | 'storage-access'
  | 'top-level-storage-access'
  | 'window-management'
  | 'unknown'
  | 'fileSystem';

export type PermissionRequestDetails = {
  readonly requestingUrl: string;
  readonly isMainFrame: boolean;
  readonly mediaTypes?: ReadonlyArray<'video' | 'audio'>;
};

export type PermissionRequestHandler = (
  webContents: WebContents,
  permission: Permission,
  callback: (permissionGranted: boolean) => void,
  details: PermissionRequestDetails,
) => void;

export type PermissionCheckHandler = (
  webContents: WebContents | null,
  permission: Permission,
  requestingOrigin: string,
  details: Readonly<Record<string, unknown>>,
) => boolean;

const requestHandlers = new WeakMap<Session, PermissionRequestHandler>();

/** Electron's `PreloadScriptRegistration`; a `service-worker` one is kept but never runs. */
export type PreloadScriptRegistration = {
  readonly type: 'frame' | 'service-worker';
  readonly id?: string;
  readonly filePath: string;
};

/** Electron's `PreloadScript`. */
export type PreloadScript = PreloadScriptRegistration & { readonly id: string };

// Filled by Session's static block, so the test reset is no public member.
let resetUserAgent: (target: Session) => void;

export class Session extends EventEmitter {
  #userAgent: string | undefined;
  readonly #preloadScripts: PreloadScript[] = [];
  #preloads: string[] = [];

  static {
    resetUserAgent = (target) => {
      target.#userAgent = undefined;
    };
  }

  readonly cookies = new Cookies();

  /** `app.userAgentFallback` (the engine's own, by default) until set. */
  getUserAgent(): string {
    return this.#userAgent ?? app.userAgentFallback;
  }

  /** Applies to windows created afterwards; use `webContents.setUserAgent` for a live one. */
  setUserAgent(userAgent: string): void {
    this.#userAgent = userAgent;
  }

  /**
   * Clears all website data on macOS and Linux, only cookies and fetch caches on Windows.
   * A `storages` or `origin` filter rejects rather than widening to everything.
   */
  clearStorageData(options?: {
    readonly origin?: string;
    readonly storages?: readonly string[];
  }): Promise<void> {
    if (options?.origin !== undefined || options?.storages !== undefined) {
      return Promise.reject(
        new UnsupportedPlatformError('session.clearStorageData: origin/storages filters'),
      ); // ponytail: per-type clearing needs a data-type mask on every backend
    }
    ensureStarted();
    return getBackend().clearStorageData();
  }

  /**
   * Consulted where the engine asks first: macOS camera and microphone, every Blink permission
   * (Blink keeps an origin's answer in its profile). `null` restores WebKit's prompt, Blink's grant.
   */
  setPermissionRequestHandler(handler: PermissionRequestHandler | null): void {
    if (handler === null) {
      requestHandlers.delete(this);
    } else {
      requestHandlers.set(this, handler);
    }
  }

  /** Accepted, but never called: WebKit answers permission checks itself (warned once). */
  setPermissionCheckHandler(handler: PermissionCheckHandler | null): void {
    if (handler !== null) {
      warnInert('session.setPermissionCheckHandler');
    }
  }

  /** A `frame` preload runs in every window created afterwards, before its own preload. */
  registerPreloadScript(script: PreloadScriptRegistration): string {
    if (!isAbsolute(script.filePath)) {
      throw new InvalidArgumentError(
        `a preload script's filePath must be absolute: ${script.filePath}`,
      );
    }
    const id = script.id ?? crypto.randomUUID();
    if (this.#preloadScripts.some((registered) => registered.id === id)) {
      throw new InvalidArgumentError(`a preload script with id ${id} is already registered`);
    }
    this.#preloadScripts.push({ type: script.type, id, filePath: script.filePath });
    return id;
  }

  unregisterPreloadScript(id: string): void {
    const at = this.#preloadScripts.findIndex((script) => script.id === id);
    if (at !== -1) {
      this.#preloadScripts.splice(at, 1);
    }
  }

  getPreloadScripts(): PreloadScript[] {
    return this.#preloadScripts.map((script) => ({ ...script }));
  }

  /** Electron's older frame preload list, still called by libraries; runs before the registered ones. */
  setPreloads(preloads: readonly string[]): void {
    this.#preloads = [...preloads];
  }

  getPreloads(): string[] {
    return [...this.#preloads];
  }

  /** Throws: WebKit has no request interception, and a security hook must never silently do nothing. */
  get webRequest(): never {
    throw unsupportedMember('session.webRequest');
  }
}

/** @internal */
export const resetSessionForTesting = (target: Session): void => resetUserAgent(target);

/** A web view whose engine never asks: warn once that the app's handler goes unheard. */
export const notePermissionsUnasked = (target: Session): void => {
  if (requestHandlers.has(target)) {
    warnInert('session.setPermissionRequestHandler');
  }
};

/** An engine's permission prompt, routed through the app's handler; without one the engine decides. */
export const decidePermissionRequest = (
  contents: WebContents,
  request: NativePermissionRequest,
  decide: (granted: boolean | undefined) => void,
  onHandlerError: (error: unknown) => void = reportCallbackError,
): void => {
  const handler = requestHandlers.get(contents.session);
  if (handler === undefined) {
    decide(undefined);
    return;
  }
  let answered = false;
  const answer = (granted: boolean): void => {
    if (!answered) {
      answered = true;
      decide(granted === true);
    }
  };
  const { permission, ...details } = request;
  try {
    handler(contents, permission, answer, details);
  } catch (error) {
    answer(false);
    onHandlerError(error);
  }
};

const defaultSession = new Session();

/** Electron's `session`: one session, so a named partition throws rather than share its cookies. */
export const session: {
  readonly defaultSession: Session;
  fromPartition(partition: string, options?: { readonly cache?: boolean }): Session;
} = {
  defaultSession,
  /** `''` is the default session, as in Electron. */
  fromPartition(partition: string, _options?: { readonly cache?: boolean }): Session {
    if (partition === '') {
      return defaultSession;
    }
    throw unsupportedMember('session.fromPartition');
  },
};
