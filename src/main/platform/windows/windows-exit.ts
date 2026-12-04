import { createLogger } from '../../../common/logger';

const log = createLogger('windows-exit');

type ExitListener = (code: number) => void;

/** The `process` surface the hook needs; a test passes an EventEmitter. */
type ExitTarget = {
  on(event: 'exit', listener: ExitListener): unknown;
  listeners(event: 'exit'): readonly ExitListener[];
};

/**
 * D043: a live WinCairo engine crashes in its DLL-detach teardown on a normal exit, so the
 * process ends in `terminate` (TerminateProcess). The kill would skip every `exit` listener
 * registered after this hook (an app's state save, a library's lock release), so it runs them
 * first, each on its own.
 */
export const installTerminatingExit = (
  terminate: (code: number) => void,
  target: ExitTarget = process,
): void => {
  const hook: ExitListener = (code) => {
    const listeners = target.listeners('exit');
    for (const listener of listeners.slice(listeners.indexOf(hook) + 1)) {
      try {
        listener.call(target, code);
      } catch (error) {
        log.error("an 'exit' listener threw", error);
      }
    }
    terminate(code);
  };
  target.on('exit', hook);
};
