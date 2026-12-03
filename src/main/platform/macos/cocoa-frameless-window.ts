import { msgSendPtrReturnsU8 } from './cocoa-msgsend-variants';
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
