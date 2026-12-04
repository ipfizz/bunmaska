import { type EventEmitter, once } from 'node:events';

/** Lets the native pump (GTK's or Cocoa's) run for `ms`: it rides Bun's timers, so this is a sleep. */
export const pump = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Pumps until `predicate()` holds or `budgetMs` passes; the caller asserts which. */
export const pumpUntil = async (predicate: () => boolean, budgetMs: number): Promise<void> => {
  for (let waited = 0; waited < budgetMs && !predicate(); waited += 20) {
    await pump(20);
  }
};

/** `promise`, or a rejection naming `what` once `ms` pass first. */
export const withDeadline = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
};

/** The arguments of `emitter`'s next `event`, within `ms`. */
export const nextEvent = (emitter: EventEmitter, event: string, ms = 8000): Promise<unknown[]> =>
  withDeadline(once(emitter, event), ms, event);
