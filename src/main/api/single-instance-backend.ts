import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createLogger } from '../../common/logger';
import { sendToUnixSocketSync } from '../platform/unix-socket-sync';
import type { LockBackend } from './single-instance';

const log = createLogger('single-instance');

type UnixSocketListener = { stop(closeActiveConnections?: boolean): void };

/** Stateful (it holds the server `stop` closes): one instance per lock. */
export const createLockBackend = (): LockBackend => {
  let server: UnixSocketListener | undefined;
  let removeLockOnExit: (() => void) | undefined;
  let socketOnExit: string | undefined;

  const removeFile = (path: string): void => {
    try {
      rmSync(path, { force: true });
    } catch (error) {
      log.warn(`could not remove ${path}`, error);
    }
  };

  return {
    tryCreateLock(lockPath, pid) {
      try {
        mkdirSync(dirname(lockPath), { recursive: true });
        // `wx` fails if the file already exists: the atomic acquire.
        writeFileSync(lockPath, String(pid), { flag: 'wx' });
        // A lock left behind names a pid the OS will reuse, blocking every later launch.
        // Prepended so it runs before the Windows TerminateProcess exit hook (D043).
        // The socket goes too: Chromium leaves no singleton file behind a clean exit.
        removeLockOnExit = () => {
          removeFile(lockPath);
          if (socketOnExit !== undefined) {
            removeFile(socketOnExit);
          }
        };
        process.prependOnceListener('exit', removeLockOnExit);
        return true;
      } catch {
        return false;
      }
    },

    readLock(lockPath) {
      try {
        const ageMs = Date.now() - statSync(lockPath).mtimeMs;
        // `wx` creates the file before it writes the pid, so a racing reader can see it empty.
        const pid = Number.parseInt(readFileSync(lockPath, 'utf8').trim(), 10);
        return { pid: Number.isInteger(pid) ? pid : undefined, ageMs };
      } catch {
        return undefined;
      }
    },

    isAlive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // EPERM: the process exists but belongs to another user, so it is alive.
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    },

    clearLock(lockPath) {
      removeFile(lockPath);
    },

    startServer(socketPath, onMessage) {
      // A leftover socket file from a crashed primary would block bind.
      removeFile(socketPath);
      socketOnExit = socketPath;
      const chunks = new WeakMap<object, Uint8Array[]>();
      server = Bun.listen<undefined>({
        unix: socketPath,
        socket: {
          open(socket) {
            chunks.set(socket, []);
          },
          data(socket, data) {
            chunks.get(socket)?.push(data);
          },
          close(socket) {
            const parts = chunks.get(socket) ?? [];
            chunks.delete(socket);
            if (parts.length > 0) {
              onMessage(Buffer.concat(parts).toString('utf8'));
            }
          },
          error(_socket, error) {
            log.warn('single-instance server socket error', error);
          },
        },
      });
    },

    handOff(socketPath, json) {
      return sendToUnixSocketSync(socketPath, Buffer.from(json, 'utf8'));
    },

    async notify(socketPath, json) {
      try {
        await new Promise<void>((resolve, reject) => {
          void Bun.connect<undefined>({
            unix: socketPath,
            socket: {
              open(socket) {
                socket.write(json);
                socket.end();
              },
              data() {
                // The primary does not reply.
              },
              close() {
                resolve();
              },
              error(_socket, error) {
                reject(error);
              },
            },
          }).catch(reject);
        });
      } catch (error) {
        log.warn('could not notify the primary instance', error);
      }
    },

    sleep(ms) {
      Bun.sleepSync(ms);
    },

    stop(lockPath, socketPath) {
      if (removeLockOnExit !== undefined) {
        process.removeListener('exit', removeLockOnExit);
        removeLockOnExit = undefined;
      }
      server?.stop(true);
      server = undefined;
      removeFile(lockPath);
      removeFile(socketPath);
    },
  };
};
