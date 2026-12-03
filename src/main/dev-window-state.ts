/** Dev-only state in `BUNMASKA_DEV_STATE`: window 1's bounds and the preloads windows bundled. */

import { readFileSync, writeFileSync } from 'node:fs';
import type { Rect } from './platform/native';

/** Debounce for state writes; a drag emits a move per frame. */
export const DEV_STATE_WRITE_DEBOUNCE_MS = 300;

export type Size = { readonly width: number; readonly height: number };

export type DevState = {
  readonly bounds?: Rect;
  /** The size the code asked for when `bounds` were saved: a different ask wins over them. */
  readonly requested?: Size;
  /** Absolute paths of the preloads this run's windows bundled, for the dev file classifier. */
  readonly preloads?: readonly string[];
};

const numbers = (value: unknown, keys: readonly string[]): number[] | undefined => {
  if (value === null || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const nums = keys.map((key) => record[key]);
  return nums.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? (nums as number[])
    : undefined;
};

/** Parse a state file; an invalid part is dropped on its own, never the rest. */
export const parseDevState = (raw: string): DevState => {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {};
  }
  if (value === null || typeof value !== 'object') {
    return {};
  }
  const record = value as Record<string, unknown>;
  const rect = numbers(record['bounds'], ['x', 'y', 'width', 'height']);
  const size = numbers(record['requested'], ['width', 'height']);
  const preloads = record['preloads'];
  const [x = 0, y = 0, width = 0, height = 0] = rect ?? [];
  return {
    ...(rect !== undefined && width >= 50 && height >= 50
      ? { bounds: { x, y, width, height } }
      : {}),
    ...(size !== undefined ? { requested: { width: size[0] ?? 0, height: size[1] ?? 0 } } : {}),
    ...(Array.isArray(preloads)
      ? { preloads: preloads.filter((p): p is string => typeof p === 'string') }
      : {}),
  };
};

/** The persisted state, or `{}` (no env var, no file, bad contents). */
export const readDevState = (statePath: string | undefined): DevState => {
  if (statePath === undefined || statePath === '') {
    return {};
  }
  try {
    return parseDevState(readFileSync(statePath, 'utf8'));
  } catch {
    return {};
  }
};

/** Every failure is swallowed: lost dev state must not affect the app. */
const writeDevState = (statePath: string, change: DevState): void => {
  try {
    writeFileSync(statePath, `${JSON.stringify({ ...readDevState(statePath), ...change })}\n`);
  } catch {
    // Best effort.
  }
};

/** Whether `rect` overlaps any of `areas`; saved bounds on an unplugged display do not. */
export const onAnyArea = (rect: Rect, areas: readonly Rect[]): boolean =>
  areas.some(
    (a) =>
      rect.x < a.x + a.width &&
      a.x < rect.x + rect.width &&
      rect.y < a.y + a.height &&
      a.y < rect.y + rect.height,
  );

/** Where window 1 reopens: in its saved bounds, or at their position once its size is the code's. */
export type DevPlacement =
  | { readonly bounds: Rect }
  | { readonly position: { readonly x: number; readonly y: number } };

/**
 * The saved bounds while they overlap a display. Only their position when the code now asks for
 * another size or the window cannot be resized: a size edit in main.ts must show on restart.
 */
export const devPlacement = (
  state: DevState,
  requested: Size,
  resizable: boolean,
  areas: () => readonly Rect[],
): DevPlacement | undefined => {
  const { bounds } = state;
  if (bounds === undefined || !onAnyArea(bounds, areas())) {
    return undefined;
  }
  const sameAsk =
    state.requested?.width === requested.width && state.requested.height === requested.height;
  return resizable && sameAsk ? { bounds } : { position: { x: bounds.x, y: bounds.y } };
};

/** A debounced writer of window 1's bounds, saved with the size its code asked for. */
export const makeDevWindowStateWriter = (
  statePath: string,
  getBounds: () => Rect,
  requested: Size,
): (() => void) => {
  let pending: ReturnType<typeof setTimeout> | undefined;
  return () => {
    if (pending !== undefined) {
      clearTimeout(pending);
    }
    pending = setTimeout(() => {
      pending = undefined;
      writeDevState(statePath, { bounds: getBounds(), requested });
    }, DEV_STATE_WRITE_DEBOUNCE_MS);
    pending.unref?.();
  };
};

const recorded = new Set<string>();

/** Note a preload a window bundled; the first a run records replaces the last run's list. */
export const recordDevPreload = (statePath: string, absolutePath: string): void => {
  if (!recorded.has(absolutePath)) {
    recorded.add(absolutePath);
    writeDevState(statePath, { preloads: [...recorded] });
  }
};
