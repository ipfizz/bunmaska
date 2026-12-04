import { msgSendPtr, msgSendPtrReturnsU8, msgSendReturnsI64 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { defineObjcClass } from './cocoa-runtime-class';
import type { Handle } from './objc';

let cachedClass: Handle | undefined;

/**
 * An NSWindow for frame: false. Without a title bar AppKit answers NO to becoming
 * key or main, and -performClose: only beeps, so both are overridden.
 */
export const framelessWindowClass = (): Handle => {
  cachedClass ??= defineObjcClass('BunmaskaFramelessWindow', 'NSWindow', [
    {
      selector: 'canBecomeKeyWindow',
      typeEncoding: 'c@:',
      args: [],
      returns: 'bool',
      impl: () => 1,
    },
    {
      selector: 'canBecomeMainWindow',
      typeEncoding: 'c@:',
      args: [],
      returns: 'bool',
      impl: () => 1,
    },
    {
      selector: 'performClose:',
      typeEncoding: 'v@:@',
      args: ['object'],
      impl: (self) => {
        const rt = cocoa();
        const delegate = rt.msgSend(self, rt.selectors.get('delegate'));
        const allowed =
          delegate === 0n ||
          msgSendPtrReturnsU8(delegate, rt.selectors.get('windowShouldClose:'), self) === 1;
        if (allowed) {
          rt.msgSend(self, rt.selectors.get('close'));
        }
      },
    },
  ]);
  return cachedClass;
};

/** `NSEventTypeLeftMouseDown`, `NSEventTypeLeftMouseDragged`. */
const LEFT_MOUSE_DOWN = 1n;
const LEFT_MOUSE_DRAGGED = 6n;

/**
 * Hands a press the page reported on an `--app-region: drag` element to the window server. The
 * report arrives after the press, so a click already released must not start a drag.
 */
export const startWindowDrag = (window: Handle): void => {
  const rt = cocoa();
  const app = rt.msgSend(rt.classes.get('NSApplication'), rt.selectors.get('sharedApplication'));
  const event = rt.msgSend(app, rt.selectors.get('currentEvent'));
  const type = event === 0n ? 0n : msgSendReturnsI64(event, rt.selectors.get('type'));
  if (type === LEFT_MOUSE_DOWN || type === LEFT_MOUSE_DRAGGED) {
    msgSendPtr(window, rt.selectors.get('performWindowDragWithEvent:'), event);
  }
};
