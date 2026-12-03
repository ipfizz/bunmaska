// `<engine>-<api>-<upstream>-<rev>-<os>-<arch>`, no dash inside a field. The soname is shared
// across releases, so the id carries the version; `system` is reserved and never parses.

import { InvalidArgumentError } from './errors';
import { compareVersions } from './manifest';
import type { Arch } from './platform';

/**
 * `webkit` covers WinCairo + macOS (D044). `cef` is the opt-in Blink engine (D048): its `api`
 * is the CEF version and its `upstream` the Chromium version.
 */
export type EngineFamily = 'webkitgtk' | 'webkit' | 'cef';

export type EngineOs = 'linux' | 'macos' | 'windows';

/** The structured form of an engine-id. */
export type EngineRef = {
  readonly engine: EngineFamily;
  /** API/soname generation, e.g. `6.0`. */
  readonly api: string;
  /** Upstream WebKit release, e.g. `2.52.4` (dotted numeric). */
  readonly upstream: string;
  /** Bunmaska build revision of that upstream, e.g. `bunmaska1`. */
  readonly rev: string;
  readonly os: EngineOs;
  readonly arch: Arch;
};

/** The reserved sentinel meaning "use the OS WebView" (the default). */
export const SYSTEM_ENGINE = 'system';

const ENGINE_FAMILIES: ReadonlySet<string> = new Set(['webkitgtk', 'webkit', 'cef']);
const ENGINE_OSES: ReadonlySet<string> = new Set(['linux', 'macos', 'windows']);
const ENGINE_ARCHES: ReadonlySet<string> = new Set(['x64', 'arm64']);

/** Whether `id` is the reserved system sentinel (case-insensitive). */
export const isSystemEngine = (id: string): boolean => id.trim().toLowerCase() === SYSTEM_ENGINE;

/** Throws {@link InvalidArgumentError} on `system` or any malformed field. */
export const parseEngineId = (id: string): EngineRef => {
  const parts = id.split('-');
  if (parts.length !== 6) {
    throw new InvalidArgumentError(
      `engine-id: expected 6 dash-separated fields, got ${parts.length} in ${JSON.stringify(id)}`,
    );
  }
  const [engine, api, upstream, rev, os, arch] = parts as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (!ENGINE_FAMILIES.has(engine)) {
    throw new InvalidArgumentError(`engine-id: unknown engine family ${JSON.stringify(engine)}`);
  }
  if (!ENGINE_OSES.has(os)) {
    throw new InvalidArgumentError(`engine-id: unknown os ${JSON.stringify(os)}`);
  }
  if (!ENGINE_ARCHES.has(arch)) {
    throw new InvalidArgumentError(`engine-id: unknown arch ${JSON.stringify(arch)}`);
  }
  if (!/^[0-9]+(\.[0-9]+)*$/.test(upstream)) {
    throw new InvalidArgumentError(
      `engine-id: upstream must be a dotted numeric version (got ${JSON.stringify(upstream)})`,
    );
  }
  // Ids become URLs, store paths and baked files: api/rev must be plain tokens
  // (alphanumeric-bounded, dots/underscores inside), never separators or escapes.
  const token = /^[A-Za-z0-9](?:[A-Za-z0-9._]*[A-Za-z0-9])?$/;
  if (!token.test(api) || !token.test(rev)) {
    throw new InvalidArgumentError(
      `engine-id: api and rev must be plain tokens (got ${JSON.stringify(api)}, ${JSON.stringify(rev)})`,
    );
  }
  return {
    engine: engine as EngineFamily,
    api,
    upstream,
    rev,
    os: os as EngineOs,
    arch: arch as Arch,
  };
};

/** Whether `id` parses as an engine-id; `system` never does. */
export const isEngineId = (id: string): boolean => {
  try {
    parseEngineId(id);
    return true;
  } catch {
    return false;
  }
};

/** How a pin applies to a machine; `malformed` includes a bare version (`2.52.4`). */
export type PinClass =
  | { readonly kind: 'system' }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'foreign'; readonly ref: EngineRef }
  | { readonly kind: 'usable'; readonly ref: EngineRef };

/** The one reading of a pin that the runtime, the build and doctor share. */
export const classifyPin = (
  pin: string,
  host: { readonly os: EngineOs; readonly arch: Arch },
): PinClass => {
  if (isSystemEngine(pin)) {
    return { kind: 'system' };
  }
  let ref: EngineRef;
  try {
    ref = parseEngineId(pin);
  } catch {
    return { kind: 'malformed' };
  }
  return ref.os === host.os && ref.arch === host.arch
    ? { kind: 'usable', ref }
    : { kind: 'foreign', ref };
};

/** Numeric order of a build revision's trailing counter (`bunmaska10` -> 10), or NaN. */
const revOrder = (rev: string): number => {
  const match = rev.match(/(\d+)$/);
  return match ? Number(match[1]) : Number.NaN;
};

/** Ascending: upstream version, then build-revision counter, then the raw id. */
export const compareEngineIds = (a: string, b: string): -1 | 0 | 1 => {
  const ra = parseEngineId(a);
  const rb = parseEngineId(b);
  const byUpstream = compareVersions(ra.upstream, rb.upstream);
  if (byUpstream !== 0) {
    return byUpstream;
  }
  const na = revOrder(ra.rev);
  const nb = revOrder(rb.rev);
  if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) {
    return na < nb ? -1 : 1;
  }
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};
