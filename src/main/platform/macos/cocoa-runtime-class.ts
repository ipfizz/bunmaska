import { BunmaskaError } from '../../../common/errors';
import { FFIType, JSCallback } from 'bun:ffi';
import { dlopen } from '../dlopen';
import { cstr } from '../cstr';
import { libraryAccessor } from '../library-accessor';
import { cocoa } from './cocoa-runtime';
import { callFromNative, type Handle, LIBOBJC_PATH } from './objc';

type MethodShape = {
  readonly selector: string;
  readonly typeEncoding: string;
  /** Kinds after `self`/`_cmd`; a BOOL is defined only in its low byte, so never read it as an object. */
  readonly args: ReadonlyArray<'object' | 'bool'>;
};

/** Gets `(self, _cmd, ...args)`. */
type Impl<Result> = (self: Handle, cmd: Handle, ...args: Handle[]) => Result;

/**
 * A JS-backed method for a runtime class. A throwing impl answers YES for `'bool'`
 * (as in Electron, a throwing listener cannot veto) and nil for `'object'`.
 */
export type ObjcMethodSpec =
  | (MethodShape & { readonly returns?: 'void'; readonly impl: Impl<void> })
  | (MethodShape & { readonly returns: 'bool'; readonly impl: Impl<0 | 1> })
  /** A Handle (0n = nil); also any other 64-bit scalar the selector returns. */
  | (MethodShape & { readonly returns: 'object'; readonly impl: Impl<Handle> });

const getRuntime = libraryAccessor('macos', 'objc runtime class', () =>
  dlopen(LIBOBJC_PATH, {
    objc_allocateClassPair: {
      args: [FFIType.u64, FFIType.cstring, FFIType.u64],
      returns: FFIType.u64,
    },
    objc_registerClassPair: {
      args: [FFIType.u64],
      returns: FFIType.void,
    },
    class_addMethod: {
      args: [FFIType.u64, FFIType.u64, FFIType.u64, FFIType.cstring],
      returns: FFIType.u8,
    },
  }),
);

// Never close these: a registered class and its IMPs live for the whole process.
const retainedCallbacks: JSCallback[] = [];

const buildCallback = (method: ObjcMethodSpec): JSCallback => {
  const args = [
    FFIType.u64,
    FFIType.u64,
    ...method.args.map((kind) => (kind === 'bool' ? FFIType.u8 : FFIType.u64)),
  ];
  const impl = method.impl as (...handles: Handle[]) => unknown;
  const call = (raw: ReadonlyArray<number | bigint>): unknown =>
    impl(...raw.map((value) => BigInt(value)));
  if (method.returns === 'bool') {
    return new JSCallback(
      (...raw: number[]): number => callFromNative(1, () => (call(raw) === 1 ? 1 : 0)),
      { args, returns: FFIType.u8 },
    );
  }
  if (method.returns === 'object') {
    return new JSCallback(
      (...raw: number[]): bigint =>
        callFromNative(0n, () => {
          const result = call(raw);
          return typeof result === 'bigint' ? result : 0n;
        }),
      { args, returns: FFIType.u64 },
    );
  }
  return new JSCallback(
    (...raw: number[]) => {
      callFromNative(undefined, () => {
        call(raw);
      });
    },
    { args, returns: FFIType.void },
  );
};

/** Register an ObjC class whose IMPs are JSCallbacks (D026); throws off macOS. */
export const defineObjcClass = (
  name: string,
  superclassName: string,
  methods: ReadonlyArray<ObjcMethodSpec>,
): Handle => {
  const runtime = getRuntime();
  const rt = cocoa();
  const superclass = rt.classes.get(superclassName);
  const cls = runtime.symbols.objc_allocateClassPair(superclass, cstr(name), 0n);
  // Nil means the name is taken; class_addMethod on nil corrupts silently.
  if (cls === 0n) {
    throw new BunmaskaError(
      `defineObjcClass: objc_allocateClassPair returned nil for ${JSON.stringify(name)} - the class name is already registered in this process`,
    );
  }

  for (const method of methods) {
    const callback = buildCallback(method);
    retainedCallbacks.push(callback);
    if (
      callback.ptr === null ||
      runtime.symbols.class_addMethod(
        cls,
        rt.selectors.get(method.selector),
        BigInt(callback.ptr),
        cstr(method.typeEncoding),
      ) === 0
    ) {
      throw new BunmaskaError(
        `defineObjcClass: could not add ${method.selector} to ${name} (a duplicate selector, or no IMP)`,
      );
    }
  }

  runtime.symbols.objc_registerClassPair(cls);
  return cls;
};

/** A runtime-class instance owned +1. `dispose` unroutes and releases it, once. */
export type RoutedObject = {
  readonly handle: Handle;
  /** Detach the instance from its owner first, or a late callback reaches a freed instance. */
  readonly dispose: () => void;
};

/**
 * A factory for instances of an `NSObject` subclass, defined on first use, whose IMPs find the
 * instance's routes by `self` (D026).
 */
export const routedClass = <Routes>(
  name: string,
  methods: (routesOf: (self: Handle) => Routes | undefined) => ReadonlyArray<ObjcMethodSpec>,
): ((routes: Routes) => RoutedObject) => {
  const registry = new Map<Handle, Routes>();
  let cls: Handle | undefined;
  return (routes) => {
    const rt = cocoa();
    cls ??= defineObjcClass(
      name,
      'NSObject',
      methods((self) => registry.get(self)),
    );
    const handle = rt.msgSend(rt.msgSend(cls, rt.selectors.get('alloc')), rt.selectors.get('init'));
    registry.set(handle, routes);
    let disposed = false;
    return {
      handle,
      dispose: () => {
        if (disposed) {
          return;
        }
        disposed = true;
        registry.delete(handle);
        rt.msgSend(handle, rt.selectors.get('release'));
      },
    };
  };
};

/**
 * The one shared instance of a target-action class (D026), defined on first use: its `action`
 * hands the sender to `onAction`, which finds the sender's handler.
 */
export const sharedActionTarget = (
  name: string,
  action: string,
  onAction: (sender: Handle) => void,
  methods: ReadonlyArray<ObjcMethodSpec> = [],
): (() => Handle) => {
  let target: Handle | undefined;
  return () => {
    if (target === undefined) {
      const rt = cocoa();
      const cls = defineObjcClass(name, 'NSObject', [
        {
          selector: action,
          typeEncoding: 'v@:@',
          args: ['object'],
          impl: (_self, _cmd, sender) => onAction(sender),
        },
        ...methods,
      ]);
      target = rt.msgSend(rt.msgSend(cls, rt.selectors.get('alloc')), rt.selectors.get('init'));
    }
    return target;
  };
};
