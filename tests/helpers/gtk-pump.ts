/** Lets the cooperative pump run GTK for `ms`: it rides Bun's timers, so this is a sleep. */
export const pump = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Pumps until `predicate()` holds or `budgetMs` passes; the caller asserts which. */
export const pumpUntil = async (predicate: () => boolean, budgetMs: number): Promise<void> => {
  for (let waited = 0; waited < budgetMs && !predicate(); waited += 20) {
    await pump(20);
  }
};
