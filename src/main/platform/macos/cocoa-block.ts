import { CFunction, FFIType, JSCallback, type Pointer, ptr, read } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { dlopen } from '../dlopen';
import { libraryAccessor } from '../library-accessor';
import { callFromNative, dataSymbolAddress, type Handle, ptrIn } from './objc';

/**
 * Hand-built ObjC Blocks for completion-handler APIs (D022b). The runtime calls a
 * block as `invoke(block, ...args)`, reading `invoke` at offset 16:
 *
 * ```
 * struct Block_literal { void *isa; int flags; int reserved; void *invoke; void *descriptor; }
 * struct Block_descriptor { unsigned long reserved; unsigned long size; }
 * ```
 *
 * - `isa` = `&_NSConcreteGlobalBlock`: a GLOBAL block captures nothing, so the
 *   runtime never copies or frees it.
 * - `flags` = `BLOCK_IS_GLOBAL` (1 << 28). No copy/dispose helpers and no signature:
 *   direct invocation needs neither (verified with `dispatch_async` + the run loop).
 * - `invoke` = a JSCallback whose first parameter is the block itself.
 *
 * The literal and JSCallback stay in {@link retained} until the block fires, then
 * close on a deferred tick, never inside their own invocation (D022b).
 */

const BLOCK_IS_GLOBAL = 1 << 28;
const BLOCK_LITERAL_SIZE = 32;

let cachedIsa: Pointer | undefined;
/** `&_NSConcreteGlobalBlock`, the isa every global block points at. */
const globalBlockIsa = (): Pointer => {
  cachedIsa ??= dataSymbolAddress('/usr/lib/libSystem.B.dylib', '_NSConcreteGlobalBlock');
  return cachedIsa;
};

let sharedDescriptor: BigUint64Array | undefined;
/** A single `{ reserved: 0, size: 32 }` descriptor shared by all helper-less blocks. */
const descriptorPtr = (): Pointer => {
  sharedDescriptor ??= new BigUint64Array([0n, BigInt(BLOCK_LITERAL_SIZE)]);
  return ptr(sharedDescriptor);
};

type RetainedBlock = { readonly literal: Uint8Array; readonly cb: JSCallback };
const retained = new Map<Handle, RetainedBlock>();

/** Number of blocks still awaiting their callback. Test-only. */
export const retainedBlockCount = (): number => retained.size;

/** A value the runtime can pass to a block parameter (an id/pointer or integer). */
export type BlockArg = number | bigint | null;

/**
 * Build a block for a completion handler called exactly once; it frees itself after
 * firing. `argTypes` follow the implicit block pointer, which `handler` never sees.
 * Declare ObjC object params as `FFIType.u64`: `ptr` loses tagged-pointer bits (D029).
 * `threadsafe` for a handler called on another queue (AVFoundation's): it runs later, on the JS thread.
 */
export const makeOneShotBlock = (
  handler: (...args: BlockArg[]) => void,
  argTypes: readonly FFIType[] = [],
  { threadsafe = false }: { readonly threadsafe?: boolean } = {},
): Handle => {
  let blockPtr = 0n;
  const cb = new JSCallback(
    (...all: BlockArg[]) => {
      callFromNative(undefined, () => handler(...all.slice(1)));
      setTimeout(() => {
        retained.delete(blockPtr);
        cb.close();
      }, 0).unref();
    },
    { args: [FFIType.ptr, ...argTypes], returns: FFIType.void, threadsafe },
  );
  const invokePtr = cb.ptr;
  if (invokePtr === null) {
    cb.close();
    throw new FFIError('cocoa-block: failed to allocate the block JSCallback');
  }

  const literal = new Uint8Array(BLOCK_LITERAL_SIZE);
  const view = new DataView(literal.buffer);
  view.setBigUint64(0, BigInt(globalBlockIsa()), true); // isa
  view.setInt32(8, BLOCK_IS_GLOBAL, true); // flags
  view.setInt32(12, 0, true); // reserved
  view.setBigUint64(16, BigInt(invokePtr), true); // invoke
  view.setBigUint64(24, BigInt(descriptorPtr()), true); // descriptor

  blockPtr = BigInt(ptr(literal));
  retained.set(blockPtr, { literal, cb });
  return blockPtr;
};

const blockRuntime = libraryAccessor('macos', 'libSystem blocks', () =>
  dlopen('/usr/lib/libSystem.B.dylib', {
    _Block_copy: { args: [FFIType.u64], returns: FFIType.u64 },
    _Block_release: { args: [FFIType.u64], returns: FFIType.void },
  }),
);

/**
 * Copy WebKit's completion block and return a one-shot caller for it. WebKit raises an
 * uncatchable NSException if the block is freed uncalled, so every path must call the reply.
 */
export const holdReply = (
  block: Handle,
  argTypes: FFIType[],
): ((...args: (number | bigint)[]) => void) => {
  const blocks = blockRuntime().symbols;
  const held = blocks._Block_copy(block);
  return (...args) => {
    // A Block's invoke pointer lives at offset 16 and takes the block itself first (D022b).
    const invoke = CFunction({
      ptr: read.u64(ptrIn(held), 16),
      args: [FFIType.u64, ...argTypes],
      returns: FFIType.void,
    });
    try {
      invoke(held, ...args);
    } finally {
      invoke.close();
      blocks._Block_release(held);
    }
  };
};
