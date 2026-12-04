// The primary/secondary decision must stay SYNCHRONOUS (Electron's contract, D031): the lock
// file names the primary, and its unix socket proves it is alive and takes the argv hand-off.

import { createLogger } from '../../common/logger';

const log = createLogger('single-instance');

/** A primary listens right after it takes the lock; a lock this fresh may be one still starting. */
const STARTUP_GRACE_MS = 2000;
const WAIT_STEP_MS = 25;
/** The grace in steps, plus one reclaim and its retry. */
const MAX_ATTEMPTS = STARTUP_GRACE_MS / WAIT_STEP_MS + 2;

export type SecondInstancePayload = {
  readonly argv: string[];
  readonly cwd: string;
  readonly additionalData: unknown;
};

export type LockPaths = {
  readonly lockPath: string;
  readonly socketPath: string;
  readonly pid: number;
};

export type LockBackend = {
  /** Must be ATOMIC; returns `false` when the lock file already exists. */
  tryCreateLock(lockPath: string, pid: number): boolean;
  /** The recorded pid (`undefined` while unwritten) and the lock's age; `undefined` if missing. */
  readLock(
    lockPath: string,
  ): { readonly pid: number | undefined; readonly ageMs: number } | undefined;
  isAlive(pid: number): boolean;
  /** Removes the stale lock file (a stale socket is replaced by `startServer`). */
  clearLock(lockPath: string): void;
  startServer(socketPath: string, onMessage: (json: string) => void): void;
  /**
   * SYNCHRONOUS: whether a listening primary took `json` before this returns, so a secondary
   * that quits at once loses nothing. `undefined` where this OS has no synchronous client.
   */
  handOff(socketPath: string, json: string): boolean | undefined;
  /** The asynchronous hand-off, where {@link handOff} is `undefined`. */
  notify(socketPath: string, json: string): Promise<void>;
  /** Blocks the thread: the wait for a starting primary must stay synchronous. */
  sleep(ms: number): void;
  /** Stops the server and removes the lock and socket. */
  stop(lockPath: string, socketPath: string): void;
};

export const encodePayload = (payload: SecondInstancePayload): string => JSON.stringify(payload);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** `undefined` if malformed or missing `argv`. */
export const decodePayload = (json: string): SecondInstancePayload | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  const argv = record['argv'];
  const cwd = record['cwd'];
  if (!isStringArray(argv) || typeof cwd !== 'string') {
    return undefined;
  }
  return { argv, cwd, additionalData: record['additionalData'] };
};

export class SingleInstanceManager {
  readonly #backend: LockBackend;
  readonly #paths: LockPaths;
  #locked = false;
  #pendingNotify: Promise<void> | undefined;

  constructor(backend: LockBackend, paths: LockPaths) {
    this.#backend = backend;
    this.#paths = paths;
  }

  /** Whether this process is the primary. */
  has(): boolean {
    return this.#locked;
  }

  /** The asynchronous hand-off still in flight, where the OS has no synchronous one. */
  get pendingNotify(): Promise<void> | undefined {
    return this.#pendingNotify;
  }

  /** `false` means another live instance holds the lock and has been handed `payload`. */
  request(
    payload: SecondInstancePayload,
    onSecondInstance: (p: SecondInstancePayload) => void,
  ): boolean {
    if (this.#locked) {
      return true;
    }
    const json = encodePayload(payload);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      if (this.#acquire(onSecondInstance)) {
        return true;
      }
      // The socket, not the recorded pid, proves the primary alive: a crashed one's pid is reused.
      const handedOff = this.#backend.handOff(this.#paths.socketPath, json);
      if (handedOff === true) {
        return false;
      }
      const lock = this.#backend.readLock(this.#paths.lockPath);
      const holderAlive =
        lock !== undefined &&
        lock.pid !== this.#paths.pid &&
        (lock.pid === undefined || this.#backend.isAlive(lock.pid));
      if (handedOff === undefined && holderAlive && lock.pid !== undefined) {
        this.#pendingNotify = this.#backend.notify(this.#paths.socketPath, json);
        return false;
      }
      if (holderAlive && lock.ageMs >= 0 && lock.ageMs < STARTUP_GRACE_MS) {
        this.#backend.sleep(WAIT_STEP_MS);
      } else {
        this.#backend.clearLock(this.#paths.lockPath); // ponytail: races a concurrent reclaim; flock/LockFileEx fixes it
      }
    }
    return false;
  }

  /** No-op when the lock is not held. */
  release(): void {
    if (!this.#locked) {
      return;
    }
    this.#backend.stop(this.#paths.lockPath, this.#paths.socketPath);
    this.#locked = false;
  }

  #acquire(onSecondInstance: (p: SecondInstancePayload) => void): boolean {
    if (!this.#backend.tryCreateLock(this.#paths.lockPath, this.#paths.pid)) {
      return false;
    }
    this.#locked = true;
    try {
      this.#backend.startServer(this.#paths.socketPath, (json) => {
        const payload = decodePayload(json);
        if (payload !== undefined) {
          onSecondInstance(payload);
        }
      });
    } catch (error) {
      // Still the primary: a later launch finds the lock but no socket, and takes over once it ages.
      log.warn(
        'single-instance socket could not listen; later launches cannot reach this one',
        error,
      );
    }
    return true;
  }
}
