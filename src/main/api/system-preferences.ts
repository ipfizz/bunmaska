import { EventEmitter } from 'node:events';
import { BunmaskaError } from '../../common/errors';
import { currentPlatform, type Platform } from '../../common/platform';
import { service } from '../platform/index';
import type {
  MediaAccessStatus,
  SystemPreferencesBackend,
  UserDefaultType,
} from '../platform/services';

export type { MediaAccessStatus, UserDefaultType };

/** What `getUserDefault` returns for each `type`, as Electron types it. */
export type UserDefaultTypes = {
  string: string;
  boolean: boolean;
  integer: number;
  float: number;
  double: number;
  url: string;
  array: unknown[];
  dictionary: Record<string, unknown>;
};

const { get: getBackend, setForTesting } = service('systemPreferences');

/** @internal */
export const setSystemPreferencesBackendForTesting = setForTesting;

/** Electron's members Bunmaska has. Each OS has only those Electron has there. */
export type SystemPreferences = EventEmitter & {
  /** macOS and Windows; Windows answers `'granted'`. Throws for another media type, as Electron. */
  getMediaAccessStatus(mediaType: 'microphone' | 'camera' | 'screen'): MediaAccessStatus;
  /** macOS: asks once, then answers from the setting. Rejects for another media type. */
  askForMediaAccess(mediaType: 'microphone' | 'camera'): Promise<boolean>;
  /** macOS: with `prompt`, macOS asks the user to trust the app in System Settings. */
  isTrustedAccessibilityClient(prompt: boolean): boolean;
  /** macOS: a missing key reads as `''`, `false`, `0`, `[]` or `{}`; an unknown `type` as `undefined`. */
  getUserDefault<Type extends UserDefaultType>(key: string, type: Type): UserDefaultTypes[Type];
  /** `RRGGBBAA`, uppercase hex, as Electron returns it. Implemented on macOS only so far. */
  getAccentColor(): string;
};

type Member = Exclude<keyof SystemPreferences, keyof EventEmitter>;

const backendMember = <K extends keyof SystemPreferencesBackend>(
  name: K,
): NonNullable<SystemPreferencesBackend[K]> => {
  const member = getBackend()[name];
  if (member === undefined) {
    throw new BunmaskaError(
      `Bunmaska: systemPreferences.${name} is not implemented on ${currentPlatform()} yet`,
      { code: 'ERR_NOT_SUPPORTED' },
    );
  }
  return member;
};

const USER_DEFAULT_TYPES: ReadonlySet<string> = new Set<UserDefaultType>([
  'string',
  'boolean',
  'integer',
  'float',
  'double',
  'url',
  'array',
  'dictionary',
]);

const MEMBERS: Pick<SystemPreferences, Member> = {
  getMediaAccessStatus: (mediaType) => {
    if (!['microphone', 'camera', 'screen'].includes(mediaType)) {
      throw new Error('Invalid media type');
    }
    return backendMember('getMediaAccessStatus')(mediaType);
  },
  askForMediaAccess: async (mediaType) => {
    if (!['microphone', 'camera'].includes(mediaType)) {
      throw new Error('Invalid media type');
    }
    return backendMember('askForMediaAccess')(mediaType);
  },
  isTrustedAccessibilityClient: (prompt) =>
    backendMember('isTrustedAccessibilityClient')(Boolean(prompt)),
  getUserDefault: <Type extends UserDefaultType>(key: string, type: Type) =>
    (USER_DEFAULT_TYPES.has(type)
      ? backendMember('getUserDefault')(String(key), type)
      : undefined) as UserDefaultTypes[Type],
  getAccentColor: () => backendMember('getAccentColor')(),
};

/** Electron's platform tags for each member. */
const PLATFORM_MEMBERS: Readonly<Record<Platform, readonly Member[]>> = {
  macos: [
    'getMediaAccessStatus',
    'askForMediaAccess',
    'isTrustedAccessibilityClient',
    'getUserDefault',
    'getAccentColor',
  ],
  windows: ['getMediaAccessStatus', 'getAccentColor'],
  linux: ['getAccentColor'],
};

/** @internal */
export const createSystemPreferences = (platform: Platform): SystemPreferences => {
  const preferences = new EventEmitter();
  for (const name of PLATFORM_MEMBERS[platform]) {
    Object.defineProperty(preferences, name, { value: MEMBERS[name], writable: true });
  }
  return preferences as SystemPreferences;
};

/** Emits no events yet: Electron's `accent-color-changed` and `color-changed` are Windows and Linux events. */
export const systemPreferences = createSystemPreferences(currentPlatform());
