/** Steps every `bunmaska build` target shares. */

import { classifyPin } from '../common/engine-id';
import type { Arch, Platform } from '../common/platform';

/**
 * Info.plist and a Windows VERSIONINFO accept only numeric `major.minor.patch`:
 * `0.1.0-alpha.2+b5` -> `0.1.0`, `1.2` -> `1.2.0`, a non-numeric segment -> `0`.
 */
export const numericVersion = (version: string): string => {
  const core = (version.split('+', 1)[0] ?? '').split('-', 1)[0] ?? '';
  const parts = core
    .split('.')
    .slice(0, 3)
    .map((segment) => {
      const value = Number.parseInt(segment, 10);
      return Number.isNaN(value) ? '0' : String(value);
    });
  while (parts.length < 3) {
    parts.push('0');
  }
  return parts.join('.');
};

/** A full engine id built for `target` verbatim, else `system`; the caller warns about a downgrade. */
export const resolveBuildEngineId = (
  webkitPin: string | undefined,
  target: { readonly os: Platform; readonly arch: Arch },
): string =>
  // ponytail: a bare version (`2.52.4`) is `malformed` here; resolve it via the catalog
  webkitPin !== undefined && classifyPin(webkitPin, target).kind === 'usable'
    ? webkitPin
    : 'system';
