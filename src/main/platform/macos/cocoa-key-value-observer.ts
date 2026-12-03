import { nsString } from './cocoa-foundation';
import { msgSendPtrPtr, msgSendPtrPtrI64Ptr } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { defineObjcClass } from './cocoa-runtime-class';
import type { Handle } from './objc';

/** KVO bridge (D026): one observer instance per observation, routed by the IMP's `self`. */

const registry = new Map<Handle, () => void>();

let observerClass: Handle | undefined;

const ensureObserverClass = (): Handle => {
  observerClass ??= defineObjcClass('BunmaskaKeyValueObserver', 'NSObject', [
    {
      selector: 'observeValueForKeyPath:ofObject:change:context:',
      typeEncoding: 'v@:@@@^v',
      args: ['object', 'object', 'object', 'object'],
      impl: (self) => registry.get(self)?.(),
    },
  ]);
  return observerClass;
};

export type KeyValueObservation = {
  /**
   * Idempotent. Call before `object` is released: KVO raises an uncatchable NSException when an
   * object with a registered observer deallocates, and messages a freed observer otherwise.
   */
  readonly dispose: () => void;
};

/** Runs `onChange` after each change of `object`'s `keyPath`; it reads the new value itself. */
export const observeKeyPath = (
  object: Handle,
  keyPath: string,
  onChange: () => void,
): KeyValueObservation => {
  const rt = cocoa();
  const observer = rt.msgSend(
    rt.msgSend(ensureObserverClass(), rt.selectors.get('alloc')),
    rt.selectors.get('init'),
  );
  registry.set(observer, onChange);
  msgSendPtrPtrI64Ptr(
    object,
    rt.selectors.get('addObserver:forKeyPath:options:context:'),
    observer,
    nsString(keyPath),
    0n,
    0n,
  );
  let disposed = false;
  return {
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      msgSendPtrPtr(
        object,
        rt.selectors.get('removeObserver:forKeyPath:'),
        observer,
        nsString(keyPath),
      );
      registry.delete(observer);
      rt.msgSend(observer, rt.selectors.get('release'));
    },
  };
};
