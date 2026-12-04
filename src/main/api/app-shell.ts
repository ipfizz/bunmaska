import { EventEmitter } from 'node:events';
import { warnInert } from '../member-shims';
import { nativeApp } from '../native-app';
import { type Dock, getDock } from './app-desktop';
import { dialog } from './dialog';

/** Electron's `LoginItemSettings`. */
export type LoginItemSettings = {
  readonly openAtLogin: boolean;
  readonly openAsHidden: boolean;
  readonly wasOpenedAtLogin: boolean;
  readonly wasOpenedAsHidden: boolean;
  readonly restoreState: boolean;
  readonly status: 'not-registered' | 'enabled' | 'requires-approval' | 'not-found';
  readonly executableWillLaunchAtLogin: boolean;
  readonly launchItems: readonly unknown[];
};

const NOT_A_LOGIN_ITEM = {
  openAtLogin: false,
  openAsHidden: false,
  wasOpenedAtLogin: false,
  wasOpenedAsHidden: false,
  restoreState: false,
  status: 'not-registered',
  executableWillLaunchAtLogin: false,
} as const;

/**
 * The stateless part of Electron's `app`: what only reaches the OS shell (activation, the about
 * panel, the taskbar identity, the dock) or is inert here. {@link App} adds the state.
 */
export abstract class AppShell extends EventEmitter {
  abstract getName(): string;
  abstract getVersion(): string;

  /** No-op off macOS. */
  setActivationPolicy(policy: 'regular' | 'accessory' | 'prohibited'): void {
    nativeApp().appKit?.setActivationPolicy(policy);
  }

  /** No-op off macOS. */
  hide(): void {
    nativeApp().appKit?.hide();
  }

  /** No-op off macOS. */
  show(): void {
    nativeApp().appKit?.show();
  }

  /** `false` off macOS. */
  isHidden(): boolean {
    return nativeApp().appKit?.isHidden() ?? false;
  }

  /** `false` off macOS. */
  isActive(): boolean {
    return nativeApp().appKit?.isActive() ?? false;
  }

  /** The OS about panel; Windows has none, so a box with the name and version, as Electron's. */
  showAboutPanel(): void {
    const about = { name: this.getName(), version: this.getVersion() };
    const native = nativeApp();
    if (native.showAboutPanel !== undefined) {
      native.showAboutPanel(about);
      return;
    }
    void dialog.showMessageBox({
      type: 'info',
      title: `About ${about.name}`,
      message: `${about.name} ${about.version}`,
      buttons: ['OK'],
    });
  }

  /** Inert, warned once: the about panel cannot be customized. */
  setAboutPanelOptions(_options: Readonly<Record<string, unknown>>): void {
    warnInert('app.setAboutPanelOptions');
  }

  /** Inert, warned once: WebKit decides on GPU use itself. */
  disableHardwareAcceleration(): void {
    warnInert('app.disableHardwareAcceleration');
  }

  /** Inert, warned once: pages never get Node in Bunmaska. */
  enableSandbox(): void {
    warnInert('app.enableSandbox');
  }

  /** Windows: the taskbar and notification identity. A no-op elsewhere, as in Electron. */
  setAppUserModelId(id: string): void {
    nativeApp().setAppUserModelId?.(id);
  }

  /** `false`, warned once: a scheme is registered at build time, as Electron's packagers do. */
  setAsDefaultProtocolClient(
    _protocol: string,
    _path?: string,
    _args?: readonly string[],
  ): boolean {
    warnInert('app.setAsDefaultProtocolClient');
    return false;
  }

  /** `false`, warned once, like {@link setAsDefaultProtocolClient}. */
  removeAsDefaultProtocolClient(
    _protocol: string,
    _path?: string,
    _args?: readonly string[],
  ): boolean {
    warnInert('app.removeAsDefaultProtocolClient');
    return false;
  }

  /** `false`, warned once: the OS's default handler is not readable here. */
  isDefaultProtocolClient(_protocol: string, _path?: string, _args?: readonly string[]): boolean {
    warnInert('app.isDefaultProtocolClient');
    return false;
  }

  /** Inert, warned once: launch at login is not registered at runtime. */
  setLoginItemSettings(_settings: Readonly<Record<string, unknown>>): void {
    warnInert('app.setLoginItemSettings');
  }

  /** Electron's shape, as an app that is not a login item: {@link setLoginItemSettings} is inert. */
  getLoginItemSettings(_options?: Readonly<Record<string, unknown>>): LoginItemSettings {
    return { ...NOT_A_LOGIN_ITEM, launchItems: [] };
  }

  /** `undefined` off macOS. */
  get dock(): Dock | undefined {
    return getDock();
  }
}
