import { FFIError } from '../../../common/errors';

/** Memoised name lookups (selectors, classes); a lookup that throws is not cached. */
export class NameCache {
  readonly #cache = new Map<string, bigint>();
  readonly #resolve: (name: string) => bigint;

  constructor(resolve: (name: string) => bigint) {
    this.#resolve = resolve;
  }

  get(name: string): bigint {
    const existing = this.#cache.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const fresh = this.#resolve(name);
    this.#cache.set(name, fresh);
    return fresh;
  }
}

/** `objc_getClass` as a {@link NameCache} lookup: nil throws, so a miss is never cached. */
export const throwOnMissingClass =
  (getClass: (name: string) => bigint) =>
  (name: string): bigint => {
    const cls = getClass(name);
    // A framework loaded later may still register the class.
    if (cls === 0n) {
      throw new FFIError(`Objective-C class not found: ${name}`);
    }
    return cls;
  };
