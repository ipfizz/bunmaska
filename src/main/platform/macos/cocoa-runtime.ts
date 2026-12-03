import { cstr } from '../cstr';
import { loadCocoaFFI } from './cocoa-ffi';
import { NameCache, throwOnMissingClass } from './cocoa-name-cache';
import type { Handle } from './objc';

export type CocoaRuntime = {
  readonly selectors: NameCache;
  readonly classes: NameCache;
  readonly msgSend: (receiver: Handle, selector: Handle) => Handle;
};

let cached: CocoaRuntime | undefined;

/** The lazy process-wide Cocoa runtime (D017); throws off macOS. */
export const cocoa = (): CocoaRuntime => {
  if (cached !== undefined) {
    return cached;
  }

  const ffi = loadCocoaFFI();

  cached = {
    selectors: new NameCache((name) => ffi.symbols.sel_registerName(cstr(name))),
    classes: new NameCache(throwOnMissingClass((name) => ffi.symbols.objc_getClass(cstr(name)))),
    msgSend: (receiver, selector) => ffi.symbols.objc_msgSend(receiver, selector),
  };
  return cached;
};
