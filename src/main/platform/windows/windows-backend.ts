import { CooperativePump } from '../../run-loop';
import type { NativeApplication, NativeWindow, NativeWindowOptions } from '../native';
import { ReadyLatch } from '../seam-state';
import { setUserDataPath } from './windows-web-context';
import { ensureOleInitialized, pollWindows } from './windows-native-window';
import { createWindowsDrain } from './windows-run-loop';
import { setAppUserModelId } from './windows-shell';
import { WindowsWindow } from './windows-window';

/** Windows {@link NativeApplication}: drives the cooperative pump. */
export class WindowsApplication implements NativeApplication {
  #pump: CooperativePump | undefined;
  #started = false;
  readonly #ready = new ReadyLatch();

  start(): void {
    if (this.#started) {
      return;
    }
    ensureOleInitialized();
    this.#started = true;
    const drainMessages = createWindowsDrain();
    // ponytail: fixed 16ms poll wakes an idle app ~60x/s; upgrade = MsgWaitForMultipleObjectsEx with AdaptiveBlockingPump backoff (D047)
    this.#pump = new CooperativePump(() => {
      drainMessages();
      pollWindows();
    });
    this.#pump.start();
    this.#ready.markReady();
  }

  onReady(callback: () => void): void {
    this.#ready.onReady(callback);
  }

  createWindow(options: NativeWindowOptions): NativeWindow {
    return new WindowsWindow(options);
  }

  setAppUserModelId(id: string): void {
    setAppUserModelId(id);
  }

  setUserDataPath(path: string): void {
    setUserDataPath(path);
  }

  /** WebCore's frozen Windows default (UserAgentWin.cpp), with no application name appended. */
  defaultUserAgent(): string {
    return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  }

  quit(): void {
    if (!this.#started) {
      return;
    }
    this.#pump?.stop();
    this.#pump = undefined;
    this.#started = false;
  }
}

export const createWindowsApplication = (): NativeApplication => new WindowsApplication();
