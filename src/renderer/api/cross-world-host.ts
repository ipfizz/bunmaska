import { type ExposeFn, generateIsolatedHostSource } from './cross-world-bridge';

/** A DOM-event-bearing object the isolated host can attach to (the document). */
export type EventScope = {
  addEventListener(type: string, listener: (event: { detail?: unknown }) => void): void;
  dispatchEvent(event: { type: string; detail?: unknown }): boolean;
};

/** Minimal CustomEvent constructor shape, satisfied by the DOM's global. */
export type CustomEventCtor = new (
  type: string,
  init?: { detail?: unknown },
) => { type: string; detail?: unknown };

/** Run the canonical host source over `scope`; returns its `exposeInMainWorld`. */
export const installCrossWorldHost = (
  channelId: string,
  scope: EventScope,
  CustomEventImpl: CustomEventCtor,
): ExposeFn => {
  const fakeGlobal: Record<string, unknown> = {
    CustomEvent: CustomEventImpl,
    structuredClone: globalThis.structuredClone,
  };
  const factory = new Function(
    'globalThis',
    'document',
    `${generateIsolatedHostSource(channelId)}\nreturn globalThis.__bunmaska.exposeInMainWorld;`,
  ) as (g: Record<string, unknown>, doc: EventScope) => ExposeFn;
  return factory(fakeGlobal, scope);
};
