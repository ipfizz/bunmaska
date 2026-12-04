import { FFIType, JSCallback } from 'bun:ffi';
import { createLogger } from '../../../common/logger';
import { retainForever, toAddress } from './cef-ffi';

const log = createLogger('cef');

/**
 * A UI-thread JSCallback that never lets a JS exception unwind into CEF: a throw is logged and
 * CEF gets `fallback`, as it does when the body returns nothing (a void callback gets nothing).
 */
export const uiCallback = (
  name: string,
  args: readonly FFIType[],
  returns: FFIType,
  body: (...values: number[]) => number | undefined,
  fallback = 0,
): number => {
  const answer = returns === FFIType.void ? undefined : fallback;
  const callback = new JSCallback(
    (...raw: unknown[]) => {
      try {
        return body(...raw.map(toAddress)) ?? answer;
      } catch (error) {
        log.error(`${name} threw`, error);
        return answer;
      }
    },
    { args: [...args], returns },
  );
  retainForever(callback);
  return toAddress(callback.ptr);
};
