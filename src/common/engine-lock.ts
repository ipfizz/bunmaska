// The engine store's cross-process pidfile lock.

import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BunmaskaError } from './errors';
import { currentPlatform } from './platform';

export const LOCK_FILE = '__dirlock';
const STALE_LOCK_MS = 30_000;
const LOCK_RETRY_MS = 5;
const LOCK_TIMEOUT_MS = 10_000;

export const lockPath = (root: string): string => join(root, LOCK_FILE);

export const errorCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException).code;

/**
 * Another process holds, creates or deletes the lock. On Windows a deleted file lingers until its
 * last handle closes, and touching it fails with EPERM/EACCES/EBUSY (4 workers racing saw 1-4 each).
 */
const isContended = (error: unknown): boolean => {
  const code = errorCode(error);
  return (
    code === 'EEXIST' ||
    (currentPlatform() === 'windows' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'))
  );
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
};

/** Whether a held lock may be stolen: its holder died, or it is older than STALE_LOCK_MS. */
const isStaleLock = (lock: string): boolean => {
  const pid = Number.parseInt(readFileSync(lock, 'utf8'), 10);
  return (
    (Number.isInteger(pid) && !isAlive(pid)) || Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS
  );
};

/** Remove the lock only while it still holds `pid`: a stealer may have replaced it. */
const releaseLock = (lock: string, pid: string): void => {
  let holder: string;
  try {
    holder = readFileSync(lock, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return;
    }
    throw error;
  }
  if (holder === pid) {
    rmSync(lock, { force: true });
  }
};

/**
 * Run `fn` under the store's cross-process pidfile lock, stealing a stale one. Released
 * even if `fn` throws, but only while it still holds our pid.
 * ponytail: two contenders stealing one stale lock can both enter; add a steal lock if it bites
 */
export const withLock = async <T>(root: string, fn: () => Promise<T>): Promise<T> => {
  mkdirSync(root, { recursive: true });
  const lock = lockPath(root);
  const pid = String(process.pid);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      writeFileSync(lock, pid, { flag: 'wx' });
      break;
    } catch (error) {
      if (!isContended(error)) {
        throw error;
      }
    }
    try {
      if (isStaleLock(lock)) {
        rmSync(lock, { force: true });
        continue;
      }
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        continue; // released between our attempt and the check
      }
      if (!isContended(error)) {
        throw error;
      }
    }
    if (Date.now() > deadline) {
      throw new BunmaskaError(`engine store: timed out acquiring lock at ${lock}`, {
        code: 'ERR_ENGINE_LOCK',
      });
    }
    await Bun.sleep(LOCK_RETRY_MS);
  }
  try {
    return await fn();
  } finally {
    releaseLock(lock, pid);
  }
};
