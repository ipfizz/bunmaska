import { UnsupportedPlatformError } from '../../common/errors';
import { currentPlatform, type Platform } from '../../common/platform';

const OS_NAMES: Readonly<Record<Platform, string>> = {
  macos: 'macOS',
  linux: 'Linux',
  windows: 'Windows',
};

/** Memoise `open` on first call; throws {@link UnsupportedPlatformError} at call time off `platform`. */
export const libraryAccessor = <T>(platform: Platform, name: string, open: () => T): (() => T) => {
  let cached: T | undefined;
  return () => {
    const current = currentPlatform();
    if (current !== platform) {
      throw new UnsupportedPlatformError(
        `${name} is only supported on ${OS_NAMES[platform]}; current platform is ${current}`,
      );
    }
    if (cached === undefined) {
      cached = open();
    }
    return cached;
  };
};
