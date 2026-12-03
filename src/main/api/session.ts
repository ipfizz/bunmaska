// No BrowserWindow import: windows read the session at construction (a cycle otherwise).
import { EventEmitter } from 'node:events';
import { InvalidArgumentError, UnsupportedPlatformError } from '../../common/errors';
import { unsupportedMember } from '../member-shims';
import { service } from '../platform/index';
import { ensureNativeStarted } from '../bootstrap';
import {
  type Cookie,
  type CookieFilter,
  type CookieSetDetails,
  cookieFromSetDetails,
} from '../../common/cookie-util';
import type { SessionBackend } from '../platform/services';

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

// Filled by Session's static block, so the test reset is no public member.
let resetUserAgent: (target: Session) => void;

export class Session extends EventEmitter {
  #userAgent = '';

  static {
    resetUserAgent = (target) => {
      target.#userAgent = '';
    };
  }

  readonly cookies = new Cookies();

  /** `''` when no override is set. */
  getUserAgent(): string {
    return this.#userAgent;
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

  /** Throws: WebKit has no request interception, and a security hook must never silently do nothing. */
  get webRequest(): never {
    throw unsupportedMember('session.webRequest');
  }
}

/** @internal */
export const resetSessionForTesting = (target: Session): void => resetUserAgent(target);

const defaultSession = new Session();

/** Electron's `session`: one session, so a named partition throws rather than share its cookies. */
export const session = {
  defaultSession,
  /** `''` is the default session, as in Electron. */
  fromPartition(partition: string, _options?: { readonly cache?: boolean }): Session {
    if (partition === '') {
      return defaultSession;
    }
    throw unsupportedMember('session.fromPartition');
  },
};
