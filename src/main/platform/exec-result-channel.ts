import { createLogger } from '../../common/logger';
import { buildExecWrapper } from '../ipc/exec-wrapper';
import { EXEC_HANDLER_NAME } from './web-scripts';

const log = createLogger('eval-js');

/** Unguessable, because every frame can post to the page-world `bunmaskaExec` handler. */
const randomExecId = (): number => {
  const [high = 0, low = 0] = crypto.getRandomValues(new Uint32Array(2));
  return (high >>> 11) * 2 ** 32 + low;
};

type PendingCall = {
  readonly resolve: (outcome: string) => void;
  readonly reject: (reason: Error) => void;
};

/**
 * Async-function calls for an engine with no native one (WinCairo): the page-world wrapper posts
 * each result back under its execId. No timer: a call ends with its result, the next document
 * or the window.
 */
export class ExecResultChannel {
  readonly #evalInPage: (source: string) => void;
  readonly #pending = new Map<number, PendingCall>();
  #destroyed = false;

  constructor(evalInPage: (source: string) => void) {
    this.#evalInPage = evalInPage;
  }

  /** Runs `body` as an async function in the page world; resolves to the string it returns. */
  callAsync(body: string): Promise<string> {
    if (this.#destroyed) {
      return Promise.reject(new Error('executeJavaScript failed: web contents destroyed'));
    }
    const execId = randomExecId();
    return new Promise<string>((resolve, reject) => {
      this.#pending.set(execId, { resolve, reject });
      this.#evalInPage(buildExecWrapper(execId, EXEC_HANDLER_NAME, body));
    });
  }

  /** Settles the call a posted `{ execId, outcome }` names; malformed or unknown ones are dropped. */
  deliverExecResult(json: string): void {
    let posted: { execId?: unknown; outcome?: unknown } | null;
    try {
      posted = JSON.parse(json);
    } catch (error) {
      log.warn('dropping malformed exec result', error);
      return;
    }
    if (typeof posted?.execId !== 'number' || typeof posted.outcome !== 'string') {
      return;
    }
    const pending = this.#pending.get(posted.execId);
    this.#pending.delete(posted.execId);
    pending?.resolve(posted.outcome);
  }

  /** A new document committed: the old one's calls can never answer. */
  documentReplaced(): void {
    this.#rejectAll(new Error('executeJavaScript failed: the page navigated away'));
  }

  /** Rejects the calls in flight and refuses later ones. */
  destroy(): void {
    this.#destroyed = true;
    this.#rejectAll(new Error('executeJavaScript failed: web contents destroyed'));
  }

  #rejectAll(error: Error): void {
    for (const pending of this.#pending.values()) {
      pending.reject(error);
    }
    this.#pending.clear();
  }
}
