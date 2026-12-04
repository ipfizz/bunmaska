// A property store the optimizer cannot drop, so the value stays reachable up to the call.
const holder: { value: unknown } = { value: undefined };

/**
 * Keeps `value` reachable until this call. For an array only a native struct points at: ptr()
 * pins nothing, so without it the GC may free the array before the native call reads it (S09-01).
 */
export const keepAlive = (value: unknown): void => {
  holder.value = value;
};
