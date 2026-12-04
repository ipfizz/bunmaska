import { reportCallbackError } from '../../common/report-error';
import type {
  NativeNavigationEvent,
  NativeWindow,
  NativeWindowOpenRequest,
  NativeWindowOptions,
} from './native';

// State every backend's side of the seam (native.ts) shares, kept once so the backends cannot drift.

/**
 * An `on*` registration: adding never replaces an earlier listener. Each listener is a separate
 * native emit in Electron, so one that throws is reported and never stops the ones after it.
 */
export class Listeners<T> {
  readonly #callbacks: Array<(value: T) => void> = [];
  readonly #report: (error: unknown) => void;

  constructor(report: (error: unknown) => void = reportCallbackError) {
    this.#report = report;
  }

  add(callback: (value: T) => void): void {
    this.#callbacks.push(callback);
  }

  emit(value: T): void {
    for (const callback of this.#callbacks) {
      try {
        callback(value);
      } catch (error) {
        this.#report(error);
      }
    }
  }
}

/** Electron's `ready`: callbacks wait for {@link markReady}, then run at once; it never re-arms. */
export class ReadyLatch {
  #ready = false;
  readonly #waiting: Array<() => void> = [];

  onReady(callback: () => void): void {
    if (this.#ready) {
      callback();
    } else {
      this.#waiting.push(callback);
    }
  }

  markReady(): void {
    this.#ready = true;
    for (const callback of this.#waiting.splice(0)) {
      callback();
    }
  }
}

/**
 * Envelopes for the renderer's bridge, held until the current document's bridge runs: its first
 * message, dom-ready, or did-finish-load (a page restored from the back-forward cache fires no
 * DOMContentLoaded). Only a main-frame commit re-arms it: a download, a vetoed navigation or a
 * failed provisional load never commits and leaves the old bridge live, so re-arming on
 * did-start-loading would hold every later send forever.
 */
export class RendererBridge {
  readonly #deliver: (envelopeJson: string) => void;
  readonly #held: string[] = [];
  #ready = false;

  constructor(deliver: (envelopeJson: string) => void) {
    this.#deliver = deliver;
  }

  send(envelopeJson: string): void {
    if (this.#ready) {
      this.#deliver(envelopeJson);
    } else {
      this.#held.push(envelopeJson);
    }
  }

  /** The bridge runs: deliver the held sends in order. */
  markReady(): void {
    if (this.#ready) {
      return;
    }
    this.#ready = true;
    for (const envelopeJson of this.#held.splice(0)) {
      this.#deliver(envelopeJson);
    }
  }

  /** A new document replaced the bridge. */
  reset(): void {
    this.#ready = false;
  }

  /** Applies the rules above to a main-frame navigation event; a dead page process has no bridge. */
  observe(event: NativeNavigationEvent): void {
    if (event.type === 'did-navigate' || event.type === 'render-process-gone') {
      this.reset();
    } else if (event.type === 'dom-ready' || event.type === 'did-finish-load') {
      this.markReady();
    }
  }
}

/** Unclaimed loads kept: a same-document load never reaches a decision, so the list is capped. */
const MAX_APP_NAVIGATIONS = 16;

const canonicalUrl = (url: string): string => (URL.canParse(url) ? new URL(url).href : url);

/**
 * The loads the app started itself (loadURL, loadHTML, a reload), which Electron's will-navigate
 * never asks about. Matched by URL, not by "the next navigation": a page navigating at the same
 * moment, or a load that never reached the engine, must not slip past the app's listener.
 */
export class AppNavigations {
  readonly #urls: string[] = [];
  #started = 0;

  /** How many navigations the app started, history steps included (a listener may start one). */
  get started(): number {
    return this.#started;
  }

  expect(url: string): void {
    this.#started += 1;
    this.#urls.push(canonicalUrl(url));
    if (this.#urls.length > MAX_APP_NAVIGATIONS) {
      this.#urls.shift();
    }
  }

  /** A history step the app started; its URL is not known before it starts. */
  noteHistoryStep(): void {
    this.#started += 1;
  }

  /** Whether the navigation to `url` is one the app started; a match is used up. */
  claim(url: string): boolean {
    const index = this.#urls.indexOf(canonicalUrl(url));
    if (index === -1) {
      return false;
    }
    this.#urls.splice(index, 1);
    return true;
  }
}

/**
 * Asks `callback` about a page's window.open. `build` makes the popup's window around the
 * engine's view, at most once and only while the callback runs (the engine waits on the answer);
 * returns that view, or `undefined` when the request is refused.
 */
export const askWindowOpen = <View>(
  callback: ((request: NativeWindowOpenRequest) => void) | undefined,
  request: Omit<NativeWindowOpenRequest, 'createWindow'>,
  build: (options: NativeWindowOptions) => { readonly window: NativeWindow; readonly view: View },
): View | undefined => {
  let view: View | undefined;
  let asking = true;
  try {
    callback?.({
      ...request,
      createWindow: (options) => {
        if (!asking || view !== undefined) {
          throw new Error('a popup is built once, while its window.open is being asked');
        }
        const built = build(options);
        view = built.view;
        return built.window;
      },
    });
  } finally {
    asking = false;
  }
  return view;
};
