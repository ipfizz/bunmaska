// The systemPreferences backend contract (D024), re-exported by services.ts.

/** Electron's `systemPreferences.getMediaAccessStatus` answers. */
export type MediaAccessStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';

/** Electron's `getUserDefault` types. */
export type UserDefaultType =
  | 'string'
  | 'boolean'
  | 'integer'
  | 'float'
  | 'double'
  | 'url'
  | 'array'
  | 'dictionary';

/** The OS half of `systemPreferences`; a member an OS lacks is left out, and the API refuses it. */
export type SystemPreferencesBackend = {
  getMediaAccessStatus?(mediaType: 'microphone' | 'camera' | 'screen'): MediaAccessStatus;
  askForMediaAccess?(mediaType: 'microphone' | 'camera'): Promise<boolean>;
  isTrustedAccessibilityClient?(prompt: boolean): boolean;
  /** Electron's zero value (`''`, `false`, `0`, `[]`, `{}`) for a missing key. */
  getUserDefault?(key: string, type: UserDefaultType): unknown;
  /** `RRGGBBAA` in uppercase hex. */
  getAccentColor?(): string;
};
