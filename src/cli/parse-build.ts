import { currentPlatform } from '../common/platform';
import type { Command } from './parse-args';

export type BuildTarget = 'macos' | 'linux' | 'windows';

export type BuildOptions = {
  readonly name?: string;
  readonly id?: string;
  readonly out?: string;
  readonly icon?: string;
  readonly target?: BuildTarget;
  /** macOS code-signing identity; `-` is ad hoc, a Developer ID needs its cert in the keychain. */
  readonly sign?: string;
  /** Notarize the macOS .app (a keychain profile or an App Store Connect key; see notarize.ts). */
  readonly notarize?: boolean;
  readonly dmg?: boolean;
  readonly channel?: string;
  readonly update?: boolean;
  /** PEM private key that signs the `--update` artifact. */
  readonly updateKey?: string;
  /** Windows: a WinCairo engine directory to bundle beside the `.exe`. */
  readonly embedEngine?: string;
};

const BUILD_STRING_FLAGS = new Map<
  string,
  'name' | 'id' | 'out' | 'icon' | 'sign' | 'channel' | 'embedEngine' | 'updateKey' | 'target'
>([
  ['--target', 'target'],
  ['--name', 'name'],
  ['--id', 'id'],
  ['--out', 'out'],
  ['--icon', 'icon'],
  ['--sign', 'sign'],
  ['--channel', 'channel'],
  ['--update-key', 'updateKey'],
  ['--embed-engine', 'embedEngine'],
]);

const BUILD_BOOLEAN_FLAGS = new Map<string, 'notarize' | 'dmg' | 'update'>([
  ['--notarize', 'notarize'],
  ['--dmg', 'dmg'],
  ['--update', 'update'],
]);

const BUILD_TARGETS: ReadonlySet<BuildTarget> = new Set<BuildTarget>(['macos', 'linux', 'windows']);

const isBuildTarget = (value: string): value is BuildTarget =>
  BUILD_TARGETS.has(value as BuildTarget);

export const parseBuild = (rest: readonly string[]): Command => {
  let entry: string | undefined;
  const options: { -readonly [K in keyof BuildOptions]: BuildOptions[K] } = {};

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === undefined) {
      continue;
    }
    if (token.startsWith('--')) {
      const flag = BUILD_BOOLEAN_FLAGS.get(token);
      if (flag !== undefined) {
        options[flag] = true;
        continue;
      }
      const key = BUILD_STRING_FLAGS.get(token);
      if (key === undefined) {
        return { kind: 'error', message: `bunmaska build: unknown flag ${token}` };
      }
      const value = rest[i + 1];
      if (value === undefined) {
        return { kind: 'error', message: `bunmaska build: flag ${token} requires a value` };
      }
      if (key !== 'target') {
        options[key] = value;
      } else if (isBuildTarget(value)) {
        options.target = value;
      } else {
        return {
          kind: 'error',
          message: `bunmaska build: --target must be macos, linux or windows (got ${value})`,
        };
      }
      i += 1;
      continue;
    }
    if (entry === undefined) {
      entry = token;
      continue;
    }
    return { kind: 'error', message: `bunmaska build: unexpected argument ${token}` };
  }

  // A missing entry is legal here: dispatch falls back to the config's `entry`.
  return entry === undefined ? { kind: 'build', options } : { kind: 'build', entry, options };
};

/** `--target`, else the host platform. */
export const resolveTarget = (target: BuildTarget | undefined): BuildTarget =>
  target ?? currentPlatform();
