import type { WindowEventType } from '../native';
import { routedClass } from './cocoa-runtime-class';

/** The per-window JS handlers an `NSWindowDelegate` routes notifications to. */
export type WindowDelegateHandlers = {
  /** Return `true` to VETO the close (windowShouldClose: returns NO). */
  readonly shouldClose: () => boolean;
  /** Runs on every close path once AppKit has committed (windowWillClose:). */
  readonly willClose: () => void;
  /** A non-preventable lifecycle event fired. */
  readonly event: (type: WindowEventType) => void;
};

/**
 * Plain notifications; the preventable close pair is handled separately below. Focus follows
 * main-window status, as Electron's: a sheet, a dialog or a status-item menu takes key status
 * from a window that stays main, and must not blur it.
 */
const NOTIFICATION_EVENTS: ReadonlyArray<readonly [selector: string, type: WindowEventType]> = [
  ['windowDidBecomeMain:', 'focus'],
  ['windowDidResignMain:', 'blur'],
  ['windowDidResize:', 'resize'],
  ['windowDidMove:', 'move'],
  ['windowDidMiniaturize:', 'minimize'],
  ['windowDidDeminiaturize:', 'restore'],
];

/** An `NSWindowDelegate` routing to `handlers`; pass its `handle` to `setDelegate:`. */
export const createWindowDelegate = routedClass<WindowDelegateHandlers>(
  'BunmaskaWindowDelegate',
  (handlersOf) => [
    {
      selector: 'windowShouldClose:',
      typeEncoding: 'c@:@',
      args: ['object'],
      returns: 'bool',
      impl: (self) => {
        const handlers = handlersOf(self);
        if (handlers === undefined) {
          return 1;
        }
        // Inverted: shouldClose() is true to veto, the BOOL is NO (0) to veto.
        return handlers.shouldClose() ? 0 : 1;
      },
    },
    {
      selector: 'windowWillClose:',
      typeEncoding: 'v@:@',
      args: ['object'],
      impl: (self) => {
        handlersOf(self)?.willClose();
      },
    },
    ...NOTIFICATION_EVENTS.map(([selector, type]) => ({
      selector,
      typeEncoding: 'v@:@',
      args: ['object'] as const,
      impl: (self: bigint) => {
        handlersOf(self)?.event(type);
      },
    })),
  ],
);
