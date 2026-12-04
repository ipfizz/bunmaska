import pkg from '../../package.json';

/** Current Bunmaska version, sourced from `package.json` at build time. */
export const BUNMASKA_VERSION: string = pkg.version;

/** The Electron API level Bunmaska claims, reported as `process.versions.electron`. */
export const ELECTRON_COMPAT_VERSION = '45.0.0';

/** The oldest Bun bunmaska runs on: package.json `engines.bun`, which Bun itself never enforces. */
export const BUN_FLOOR: string = pkg.engines.bun.replace(/^>=\s*/, '');

/** Why this Bun is too old for bunmaska, or `undefined`. */
export const bunVersionProblem = (version: string = Bun.version): string | undefined =>
  Bun.semver.order(version, BUN_FLOOR) < 0
    ? `bunmaska needs Bun ${BUN_FLOOR} or newer, and this is Bun ${version}: run bun upgrade.`
    : undefined;
