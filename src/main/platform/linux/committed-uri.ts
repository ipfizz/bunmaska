import type { NativeNavigationEvent } from '../native';

/**
 * Electron's `getURL()`, the page the view shows. WebKitGTK has no getter for it:
 * `webkit_web_view_get_uri` names a navigation from its start, while the old page still runs
 * and can still send IPC, so between start and commit the last committed URI stands in.
 */
export class CommittedUri {
  readonly #active: () => string;
  #provisional = false;
  #committed = '';

  constructor(active: () => string) {
    this.#active = active;
  }

  observe(event: NativeNavigationEvent): void {
    if (event.type === 'did-start-loading') {
      this.#provisional = true;
    } else if (event.type === 'did-navigate') {
      this.#provisional = false;
      this.#committed = this.#active();
    } else if (event.type === 'did-fail-load' || event.type === 'did-stop-loading') {
      this.#provisional = false;
    }
  }

  read(): string {
    if (!this.#provisional) {
      this.#committed = this.#active();
    }
    return this.#committed;
  }
}
