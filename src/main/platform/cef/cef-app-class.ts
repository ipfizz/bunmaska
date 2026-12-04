import { FFIType, ptr } from 'bun:ffi';
import { cstr } from '../cstr';
import { dlopen } from '../dlopen';
import { libraryAccessor } from '../library-accessor';
import { cocoa } from '../macos/cocoa-runtime';
import { defineObjcClass } from '../macos/cocoa-runtime-class';
import { LIBOBJC_PATH } from '../macos/objc';
import { retainForever } from './cef-ffi';

const objcExtras = libraryAccessor('macos', 'objc super + protocols', () =>
  dlopen(LIBOBJC_PATH, {
    objc_msgSendSuper: { args: [FFIType.ptr, FFIType.u64, FFIType.u64], returns: FFIType.void },
    objc_getProtocol: { args: [FFIType.cstring], returns: FFIType.u64 },
    class_addProtocol: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u8 },
    object_getClass: { args: [FFIType.u64], returns: FFIType.u64 },
    object_setClass: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  }),
);

let handlingSendEvent = false;

/**
 * Chromium requires NSApp to be an NSApplication subclass answering
 * `isHandlingSendEvent` (CrAppControlProtocol); `sendEvent:` brackets every dispatch
 * with the flag. Must run after the CEF framework is loaded (it registers the protocols).
 */
export const installCefApplicationClass = (): void => {
  const rt = cocoa();
  const objc = objcExtras();
  const superclass = rt.classes.get('NSApplication');
  const sendEventSelector = rt.selectors.get('sendEvent:');
  const objcSuper = Buffer.alloc(16);
  retainForever(objcSuper);
  const cls = defineObjcClass('BunmaskaCefApplication', 'NSApplication', [
    {
      selector: 'isHandlingSendEvent',
      typeEncoding: 'c@:',
      args: [],
      returns: 'bool',
      impl: () => (handlingSendEvent ? 1 : 0),
    },
    {
      selector: 'setHandlingSendEvent:',
      typeEncoding: 'v@:c',
      args: ['bool'],
      impl: (_self, _cmd, flag) => {
        handlingSendEvent = flag !== 0n;
      },
    },
    {
      selector: 'sendEvent:',
      typeEncoding: 'v@:@',
      args: ['object'],
      impl: (self, _cmd, event) => {
        const previous = handlingSendEvent;
        handlingSendEvent = true;
        try {
          objcSuper.writeBigUInt64LE(self, 0);
          objcSuper.writeBigUInt64LE(superclass, 8);
          objc.symbols.objc_msgSendSuper(ptr(objcSuper), sendEventSelector, event ?? 0n);
        } finally {
          handlingSendEvent = previous;
        }
      },
    },
  ]);
  for (const name of ['CrAppProtocol', 'CrAppControlProtocol']) {
    const protocol = objc.symbols.objc_getProtocol(cstr(name));
    if (protocol !== 0n) {
      objc.symbols.class_addProtocol(cls, protocol);
    }
  }
  const app = rt.msgSend(cls, rt.selectors.get('sharedApplication'));
  // An AppKit call before ready (nativeTheme.themeSource, Menu.setApplicationMenu) already
  // made a plain NSApp, which Chromium aborts on; the subclass adds no ivars, so swap in place.
  if (objc.symbols.object_getClass(app) === superclass) {
    objc.symbols.object_setClass(app, cls);
  }
};
