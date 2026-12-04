import { pathToFileURL } from 'node:url';
import { createLogger } from '../../common/logger';
import { markHandled } from '../../common/report-error';
import type { NativeNavigationEvent } from '../platform/native';
import { resolveAppFile } from './app-environment';

const log = createLogger('web-contents');

const ERR_FAILED = -2;
const ERR_ABORTED = -3;
const ERR_INVALID_URL = -300;
const ERR_UNKNOWN_URL_SCHEME = -302;

/** Chromium's names for the net errors the backends report (Electron's `err.code`). */
const NET_ERROR_NAMES: ReadonlyMap<number, string> = new Map([
  [ERR_FAILED, 'ERR_FAILED'],
  [ERR_ABORTED, 'ERR_ABORTED'],
  [-6, 'ERR_FILE_NOT_FOUND'],
  [-7, 'ERR_TIMED_OUT'],
  [-20, 'ERR_BLOCKED_BY_CLIENT'],
  [-102, 'ERR_CONNECTION_REFUSED'],
  [-105, 'ERR_NAME_NOT_RESOLVED'],
  [-106, 'ERR_INTERNET_DISCONNECTED'],
  [ERR_INVALID_URL, 'ERR_INVALID_URL'],
  [ERR_UNKNOWN_URL_SCHEME, 'ERR_UNKNOWN_URL_SCHEME'],
]);

/** The schemes WebKit loads itself; any other, unless `protocol.handle` serves it, goes to the OS. */
const ENGINE_SCHEMES = new Set(['http:', 'https:', 'file:', 'about:', 'data:', 'blob:']);

export type LoadError = Error & {
  readonly errno: number;
  readonly code: string;
  readonly url: string;
};

/** Electron's rejection, `ERR_NAME (-n) loading 'url'`; an engine code with no name is ERR_FAILED. */
export const loadError = (errno: number, url: string, description = ''): LoadError => {
  const code = NET_ERROR_NAMES.get(errno) ?? 'ERR_FAILED';
  const detail = description === '' || description === code ? '' : `: ${description}`;
  return Object.assign(new Error(`${code} (${errno}) loading '${url.slice(0, 2048)}'${detail}`), {
    errno,
    code,
    url,
  });
};

export type LoadFileOptions = {
  /** Appended after `#`, without the `#`. */
  readonly hash?: string;
  readonly query?: Record<string, string>;
  /** Raw query string; takes precedence over `query`. */
  readonly search?: string;
};

/** `loadFile`'s URL: relative to `appPath`, percent-encoded, so a fragment goes in `options.hash`. */
export const fileUrlFor = (
  filePath: string,
  appPath: string,
  options?: LoadFileOptions,
): string => {
  const absolute = resolveAppFile(filePath, appPath);
  if (absolute.startsWith('\\\\')) {
    log.warn(
      `loadFile: UNC paths (${absolute}) are not resolved by the WebKit file loader; ` +
        'copy the files locally or serve them over http',
    );
  }
  const url = pathToFileURL(absolute);
  if (options?.search !== undefined) {
    url.search = options.search;
  } else if (options?.query !== undefined) {
    url.search = new URLSearchParams(options.query).toString();
  }
  if (options?.hash !== undefined) {
    url.hash = options.hash;
  }
  return url.href;
};

/** A fragment change in the page shown: no new document, so no load or will-navigate. */
export const isSameDocument = (from: string, to: string): boolean => {
  if (!URL.canParse(from) || !URL.canParse(to) || from === to) {
    return false;
  }
  const next = new URL(to);
  const current = new URL(from);
  if (next.hash === '') {
    return false;
  }
  next.hash = '';
  current.hash = '';
  return next.href === current.href;
};

type PendingLoad = {
  readonly url: string;
  /** Set by the next start: a finish before it belongs to the load this one replaced. */
  armed: boolean;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
};

type Waiter = { readonly resolve: () => void; readonly reject: (error: Error) => void };

/**
 * Electron's load promise and `isLoading` over the seam's navigation events, which carry no
 * navigation id. A superseded navigation's `did-fail-load(-3)` and `did-stop-loading` arrive
 * before the next load's `did-start-loading`, so aborts never settle a load and only a started
 * load can finish.
 */
export class LoadTracker {
  #pending: PendingLoad | undefined;
  #engineLoading = false;
  readonly #idleWaiters = new Set<Waiter>();
  readonly #inFlight = new Set<(error: Error) => void>();

  /** True from the load call on, not only from the engine's start, as in Electron. */
  get loading(): boolean {
    return this.#pending !== undefined || this.#engineLoading;
  }

  /**
   * The promise for loading `url` from `currentUrl`, which aborts the pending one (ERR_ABORTED).
   * `undefined` means the URL cannot load (ERR_INVALID_URL): do not hand it to the engine.
   */
  begin(url: string, currentUrl: string, servedSchemes: readonly string[]): Promise<void> {
    this.supersede(url);
    const promise = markHandled(
      new Promise<void>((resolve, reject) => {
        this.#pending = { url, armed: false, resolve, reject };
      }),
    );
    if (!URL.canParse(url)) {
      this.#settle(loadError(ERR_INVALID_URL, url));
    } else if (isSameDocument(currentUrl, url)) {
      this.#settle(undefined);
    } else {
      const scheme = new URL(url).protocol;
      if (!ENGINE_SCHEMES.has(scheme) && !servedSchemes.includes(scheme.slice(0, -1))) {
        this.#settle(loadError(ERR_UNKNOWN_URL_SCHEME, url));
      }
    }
    return promise;
  }

  /** A navigation the app started (reload, back, forward, another load) aborts the pending load. */
  supersede(url: string): void {
    this.#settle(loadError(ERR_ABORTED, url));
  }

  /** Electron's `stop()` rejects the pending load with ERR_FAILED. */
  stop(): void {
    const pending = this.#pending;
    if (pending !== undefined) {
      this.#settle(loadError(ERR_FAILED, pending.url));
    }
  }

  observe(event: NativeNavigationEvent): void {
    const pending = this.#pending;
    if (event.type === 'did-start-loading') {
      this.#engineLoading = true;
      if (pending !== undefined) {
        pending.armed = true;
      }
    } else if (event.type === 'did-finish-load' && pending?.armed === true) {
      this.#settle(undefined);
    } else if (event.type === 'did-fail-load' && event.errorCode !== ERR_ABORTED) {
      if (pending !== undefined) {
        this.#settle(loadError(event.errorCode, pending.url, event.errorDescription));
      }
    } else if (event.type === 'did-stop-loading') {
      this.#engineLoading = false;
      // Stopped without finishing or failing: stop() or the page's window.stop().
      if (pending?.armed === true) {
        this.#settle(loadError(ERR_FAILED, pending.url));
      }
    } else if (event.type === 'did-navigate') {
      this.#rejectInFlight(new Error('executeJavaScript failed: the page navigated away'));
    }
    this.#wakeIfIdle();
  }

  /** Settles at the next moment nothing loads; rejects if the contents go away first. */
  idle(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.#idleWaiters.add({ resolve, reject });
    });
  }

  /** `run`'s promise, rejected instead once its document is replaced or the contents go away. */
  track<T>(run: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const cancel = (error: Error): void => reject(error);
      this.#inFlight.add(cancel);
      run.then(resolve, reject).finally(() => this.#inFlight.delete(cancel));
    });
  }

  /** The owning window closed: Electron rejects the pending load with ERR_FAILED. */
  destroy(): void {
    this.stop();
    const gone = new Error('executeJavaScript failed: web contents destroyed');
    for (const waiter of this.#idleWaiters) {
      waiter.reject(gone);
    }
    this.#idleWaiters.clear();
    this.#rejectInFlight(gone);
  }

  #settle(outcome: Error | undefined): void {
    const pending = this.#pending;
    if (pending === undefined) {
      return;
    }
    this.#pending = undefined;
    if (outcome === undefined) {
      pending.resolve();
    } else {
      pending.reject(outcome);
    }
    this.#wakeIfIdle();
  }

  #wakeIfIdle(): void {
    if (this.loading) {
      return;
    }
    for (const waiter of this.#idleWaiters) {
      waiter.resolve();
    }
    this.#idleWaiters.clear();
  }

  #rejectInFlight(error: Error): void {
    for (const cancel of this.#inFlight) {
      cancel(error);
    }
    this.#inFlight.clear();
  }
}
