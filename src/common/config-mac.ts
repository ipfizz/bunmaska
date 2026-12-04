/** The `mac` block of `bunmaska.config`: what a macOS build adds to Info.plist and its signature. */

import { assertObject, assertOptionalStrings } from './config-assert';
import { InvalidArgumentError } from './errors';

/** A value an Info.plist can hold. */
export type PlistValue = string | number | boolean | readonly PlistValue[] | PlistDict;

export type PlistDict = { readonly [key: string]: PlistValue };

export type BunmaskaMacConfig = {
  /** URL schemes the app opens (`myapp` for `myapp://...`), so macOS sends them to `open-url`. */
  readonly protocols?: readonly string[];
  /** More Info.plist keys, such as `NSCameraUsageDescription`. */
  readonly extendInfo?: PlistDict;
  /** More entitlements, each granted `true`, such as `com.apple.security.device.camera`. */
  readonly entitlements?: readonly string[];
};

/** Info.plist keys a build writes from the app's name, id, version and icon. */
const BUILD_OWNED_KEYS: ReadonlySet<string> = new Set([
  'CFBundleName',
  'CFBundleDisplayName',
  'CFBundleIdentifier',
  'CFBundleExecutable',
  'CFBundlePackageType',
  'CFBundleInfoDictionaryVersion',
  'CFBundleShortVersionString',
  'CFBundleVersion',
  'LSMinimumSystemVersion',
  'NSHighResolutionCapable',
  'CFBundleIconFile',
]);

// RFC 3986: a letter, then letters, digits, `+`, `-` or `.`.
const URL_SCHEME = /^[a-z][a-z0-9+.-]*$/i;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

const isPlistValue = (value: unknown): value is PlistValue =>
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value)) ||
  (Array.isArray(value) && value.every(isPlistValue)) ||
  (isPlainObject(value) && Object.values(value).every(isPlistValue));

export const validateMacConfig = (raw: unknown, source: string): BunmaskaMacConfig => {
  const record = assertObject(raw, 'mac', ['protocols', 'extendInfo', 'entitlements'], source);
  const protocols = assertOptionalStrings(record['protocols'], 'mac.protocols', source);
  const badScheme = protocols?.find((scheme) => !URL_SCHEME.test(scheme));
  if (badScheme !== undefined) {
    throw new InvalidArgumentError(
      `${source}: "mac.protocols" entry ${JSON.stringify(badScheme)} is not a URL scheme (a letter, then letters, digits, +, - or .)`,
    );
  }
  const entitlements = assertOptionalStrings(record['entitlements'], 'mac.entitlements', source);
  if (entitlements?.includes('') === true) {
    throw new InvalidArgumentError(`${source}: "mac.entitlements" holds an empty name`);
  }
  const extendInfo = record['extendInfo'];
  if (extendInfo !== undefined && !(isPlainObject(extendInfo) && isPlistValue(extendInfo))) {
    throw new InvalidArgumentError(
      `${source}: "mac.extendInfo" must be an object of strings, finite numbers, booleans, arrays and objects`,
    );
  }
  for (const key of Object.keys(extendInfo ?? {})) {
    if (BUILD_OWNED_KEYS.has(key)) {
      throw new InvalidArgumentError(
        `${source}: "mac.extendInfo.${key}" is written by the build; set name, id, icon or the package.json version instead`,
      );
    }
    if (key === 'CFBundleURLTypes' && protocols !== undefined) {
      throw new InvalidArgumentError(
        `${source}: set URL schemes in "mac.protocols" or "mac.extendInfo.CFBundleURLTypes", not both`,
      );
    }
  }
  return {
    ...(protocols !== undefined ? { protocols } : {}),
    ...(extendInfo !== undefined ? { extendInfo } : {}),
    ...(entitlements !== undefined ? { entitlements } : {}),
  };
};
