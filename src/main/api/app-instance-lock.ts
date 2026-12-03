import { join } from 'node:path';
import { makeCancelableEvent } from '../../common/cancelable-event';
import type { App } from './app';
import { isAppReady } from './app-lifecycle';
import { createLockBackend } from './single-instance-backend';
import { SingleInstanceManager } from './single-instance';

const managers = new WeakMap<App, SingleInstanceManager>();

/** Made on first use, under the app's `userData`. */
const managerOf = (app: App): SingleInstanceManager => {
  let manager = managers.get(app);
  if (manager === undefined) {
    const userData = app.getPath('userData');
    manager = new SingleInstanceManager(createLockBackend(), {
      lockPath: join(userData, 'SingletonLock'),
      socketPath: join(userData, 'SingletonSocket'),
      pid: process.pid,
    });
    managers.set(app, manager);
  }
  return manager;
};

/** Electron's `requestSingleInstanceLock`: a later launch reaches this one as `second-instance`. */
export const requestAppInstanceLock = (app: App, additionalData: unknown): boolean => {
  const payload = { argv: [...process.argv], cwd: process.cwd(), additionalData };
  return managerOf(app).request(payload, (p) => {
    // Out of the socket handler, which swallows throws, and never before `ready` (Electron).
    const emit = (): void => {
      queueMicrotask(() => {
        app.emit('second-instance', makeCancelableEvent(), p.argv, p.cwd, p.additionalData);
      });
    };
    if (isAppReady(app)) {
      emit();
    } else {
      app.once('ready', emit);
    }
  });
};

/** How long an exit waits for a secondary's asynchronous hand-off (Windows has no synchronous one). */
const HAND_OFF_EXIT_WAIT_MS = 500;

/** Runs `exit` once a pending asynchronous hand-off finished, or after a short bound. */
export const exitAfterAppHandOff = (app: App, exit: () => void): void => {
  const pending = managers.get(app)?.pendingNotify;
  if (pending === undefined) {
    exit();
    return;
  }
  void Promise.race([pending, Bun.sleep(HAND_OFF_EXIT_WAIT_MS)]).then(exit);
};

export const hasAppInstanceLock = (app: App): boolean => managerOf(app).has();

export const releaseAppInstanceLock = (app: App): void => managerOf(app).release();

/** `undefined` drops the manager, so the next use makes a fresh one. @internal */
export const setAppSingleInstanceForTesting = (
  app: App,
  manager: SingleInstanceManager | undefined,
): void => {
  if (manager === undefined) {
    managers.delete(app);
  } else {
    managers.set(app, manager);
  }
};
