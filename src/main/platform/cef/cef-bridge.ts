import { PRELOAD_WORLD_NAME } from '../web-scripts';
import type { CdpParams } from './cef-devtools';

/** CDP names a context two ways; the numeric id is a per-renderer counter. */
type Context = { readonly id: number; readonly uniqueId: string };
type BindingCall = { readonly context: unknown; readonly name: unknown; readonly payload: unknown };
type BridgeEvents = {
  /** The main frame's bridge exists. */
  readonly ready: () => void;
  /** It went with its document. */
  readonly gone: () => void;
  /** It called a binding. */
  readonly call: (name: unknown, payload: unknown) => void;
};

/**
 * Which isolated context is the main frame's bridge, from CDP's Runtime events. A popup's scripts
 * run before its main frame is named, so contexts are kept by frame and binding calls made before
 * then wait; a call from any other context (a sub-frame's world has the bindings too) is dropped.
 */
export class BridgeContexts {
  readonly #byFrame = new Map<string, Context>();
  readonly #early: BindingCall[] = [];
  #mainFrameId = '';
  #current: Context | undefined;
  readonly #on: BridgeEvents;

  constructor(on: BridgeEvents) {
    this.#on = on;
  }

  get mainFrameId(): string {
    return this.#mainFrameId;
  }

  /** The main frame's bridge context, the one main's envelopes go to. */
  get current(): Context | undefined {
    return this.#current;
  }

  nameMainFrame(frameId: string): void {
    this.#mainFrameId = frameId;
    this.#adopt();
    for (const call of this.#early.splice(0)) {
      this.#route(call);
    }
  }

  /** `Runtime.executionContextCreated`. */
  created(params: CdpParams): void {
    const context = params['context'] as Context & {
      name: string;
      auxData?: { frameId?: string };
    };
    const frame = context.auxData?.frameId;
    if (context.name === PRELOAD_WORLD_NAME && frame !== undefined) {
      this.#byFrame.set(frame, { id: context.id, uniqueId: context.uniqueId });
      this.#adopt();
    }
  }

  /** `Runtime.executionContextDestroyed`, which still carries the deprecated numeric id. */
  destroyed(params: CdpParams): void {
    const unique = params['executionContextUniqueId'];
    for (const [frame, context] of this.#byFrame) {
      if (
        unique === undefined
          ? params['executionContextId'] === context.id
          : unique === context.uniqueId
      ) {
        this.#byFrame.delete(frame);
        if (context === this.#current) {
          this.#current = undefined;
          this.#on.gone();
        }
      }
    }
  }

  /** `Runtime.executionContextsCleared`. */
  cleared(): void {
    this.#byFrame.clear();
    this.#current = undefined;
    this.#on.gone();
  }

  /** `Runtime.bindingCalled`, which names its context only by number. */
  called(params: CdpParams): void {
    const call = {
      context: params['executionContextId'],
      name: params['name'],
      payload: params['payload'],
    };
    if (this.#mainFrameId === '') {
      this.#early.push(call);
    } else {
      this.#route(call);
    }
  }

  #adopt(): void {
    const context = this.#byFrame.get(this.#mainFrameId);
    if (context !== undefined && context !== this.#current) {
      this.#current = context;
      this.#on.ready();
    }
  }

  #route(call: BindingCall): void {
    if (call.context === this.#current?.id) {
      this.#on.call(call.name, call.payload);
    }
  }
}
