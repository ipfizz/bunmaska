/**
 * Awaits `promise` into a function that returns its value or rethrows its rejection, for
 * `expect(await settled(p)).toThrow(...)`. Never use expect's resolves or rejects: a test that
 * times out inside one spins bun 1.4.5 at 100% CPU instead of failing.
 */
export const settled = async (promise: PromiseLike<unknown>): Promise<() => unknown> => {
  try {
    const value = await promise;
    return () => value;
  } catch (error) {
    return () => {
      throw error;
    };
  }
};
