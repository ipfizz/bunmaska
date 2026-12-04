import type { PowerEventHandlers } from './services';

/** Where every backend reports its power-source readings. */
export type PowerSourceLatch = {
  /** Emits `onAc`/`onBattery` only when `onBattery` differs from the last reading. */
  report(onBattery: boolean, handlers: PowerEventHandlers): void;
  /** Forgets the last reading, so the next one only seeds. */
  reset(): void;
};

/**
 * Electron's `on-ac` and `on-battery` mark a switch: Chromium notifies only on a change, while
 * Windows also re-broadcasts the same source at every few percent of charge (X1-02).
 */
export const createPowerSourceLatch = (): PowerSourceLatch => {
  let last: boolean | undefined;
  return {
    report(onBattery, handlers) {
      const previous = last;
      last = onBattery;
      if (previous === undefined || previous === onBattery) {
        return;
      }
      if (onBattery) {
        handlers.onBattery?.();
      } else {
        handlers.onAc?.();
      }
    },
    reset() {
      last = undefined;
    },
  };
};
