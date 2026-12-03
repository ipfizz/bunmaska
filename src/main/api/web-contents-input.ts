import type { KeyboardInputEvent, MouseInputEvent, NativeInputEvent } from '../platform/native';

/**
 * Electron throws on a bad event: an unknown type must not silently no-op, and non-finite
 * coordinates must not coerce to a TRUSTED click at (0, 0) on whatever element sits there.
 */
export const assertValidInputEvent = (event: NativeInputEvent): void => {
  const type = (event as { type?: unknown }).type;
  if (type === 'mouseDown' || type === 'mouseUp' || type === 'mouseMove') {
    const { x, y } = event as MouseInputEvent;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new TypeError(`sendInputEvent: ${type} requires finite numeric x and y`);
    }
  } else if (type === 'keyDown' || type === 'keyUp' || type === 'char') {
    const { keyCode } = event as KeyboardInputEvent;
    if (typeof keyCode !== 'string' || keyCode.length === 0) {
      throw new TypeError(`sendInputEvent: ${type} requires a non-empty string keyCode`);
    }
  } else {
    throw new TypeError(`sendInputEvent: invalid event type ${JSON.stringify(type)}`);
  }
};
