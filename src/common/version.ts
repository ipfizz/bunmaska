import pkg from '../../package.json';

/** Current Bunmaska version, sourced from `package.json` at build time. */
export const BUNMASKA_VERSION: string = pkg.version;

/** The Electron API level Bunmaska claims, reported as `process.versions.electron`. */
export const ELECTRON_COMPAT_VERSION = '45.0.0';
