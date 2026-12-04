import type { BrowserWindow } from './browser-window';

const registry = new Map<number, BrowserWindow>();
let nextId = 1;

/** A process-unique window id, never reused within a run. */
export const take = (): number => {
  const id = nextId;
  nextId += 1;
  return id;
};

export const add = (window: BrowserWindow): void => {
  registry.set(window.id, window);
};

export const remove = (id: number): void => {
  registry.delete(id);
};

export const isEmpty = (): boolean => registry.size === 0;

/** In creation order. */
export const all = (): BrowserWindow[] => [...registry.values()];

export const byId = (id: number): BrowserWindow | undefined => registry.get(id);

/** @internal */
export const resetWindowRegistryForTesting = (): void => {
  registry.clear();
  nextId = 1;
};
