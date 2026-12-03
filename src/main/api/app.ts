import { EventEmitter } from 'node:events';
import { isAbsolute } from 'node:path';
import { InvalidArgumentError } from '../../common/errors';
import { warnInert } from '../member-shims';
import { CommandLine } from './app-command-line';
import { type AppEnvironment, defaultAppEnvironment } from './app-environment';
import { exitApp, isAppReady, quitApp, resetAppQuitting, whenAppReady } from './app-lifecycle';
import { localeCountryCode } from './app-locale';
import { resolveAppName, resolveAppVersion } from './app-metadata';
import { type AppPathName, isAppPathName, resolveAppPath } from './app-paths';
import { type Dock, displayBadgeCount, getDock } from './app-desktop';
import { Menu } from './menu';
import { installAppHooks } from './menu-roles';
import { engineUserAgent, nativeApp } from '../native-app';
import {
  exitAfterAppHandOff,
  hasAppInstanceLock,
  releaseAppInstanceLock,
  requestAppInstanceLock,
  setAppSingleInstanceForTesting,
} from './app-instance-lock';

/** The listeners a test reset drops; lifecycle ones stay, so the bootstrap wiring survives. */
const RESET_EVENTS = [
  'activate',
  'open-url',
  'open-file',
  'window-all-closed',
  'browser-window-created',
  'browser-window-focus',
  'browser-window-blur',
  'web-contents-created',
];

type TestAccess = {
  readonly setEnvironment: (app: App, env: AppEnvironment) => void;
  readonly reset: (app: App) => void;
};

// Filled by App's static block, the only code outside its methods that may touch #private state.
let testAccess: TestAccess;

/** Electron's `app`; an EventEmitter so the full listener API matches (D023). */
export class App extends EventEmitter {
  #badgeCount = 0;
  #env: AppEnvironment | undefined;
  #nameOverride: string | undefined;
  #userAgentFallback: string | undefined;
  #commandLine: CommandLine | undefined;
  readonly #pathOverrides = new Map<AppPathName, string>();

  static {
    testAccess = {
      setEnvironment: (app, env) => {
        app.#env = env;
      },
      reset: (app) => {
        app.#env = undefined;
        app.#nameOverride = undefined;
        setAppSingleInstanceForTesting(app, undefined);
        app.#userAgentFallback = undefined;
        app.#pathOverrides.clear();
        resetAppQuitting(app);
        for (const event of RESET_EVENTS) {
          app.removeAllListeners(event);
        }
      },
    };
  }

  #environment(): AppEnvironment {
    this.#env ??= defaultAppEnvironment();
    return this.#env;
  }

  /** A method, not a property, matching Electron. */
  isReady(): boolean {
    return isAppReady(this);
  }

  /** The first call triggers the native bootstrap, if a start hook is wired. */
  whenReady(): Promise<void> {
    return whenAppReady(this);
  }

  /** `setName` override, else `productName`/`name` from the app's `package.json`. */
  getName(): string {
    return resolveAppName(this.#environment().manifest, this.#nameOverride);
  }

  /** Also changes the `userData` directory name. */
  setName(name: string): void {
    this.#nameOverride = name;
  }

  get name(): string {
    return this.getName();
  }

  set name(value: string) {
    this.setName(value);
  }

  getVersion(): string {
    return resolveAppVersion(this.#environment().manifest);
  }

  /** The engine's own until set; a per-session `session.setUserAgent` wins. */
  get userAgentFallback(): string {
    return this.#userAgentFallback ?? engineUserAgent();
  }

  set userAgentFallback(value: string) {
    this.#userAgentFallback = value;
  }

  /** A compiled app's shipped files (a `.app`'s Resources), else the nearest `package.json` folder, else cwd. */
  getAppPath(): string {
    return this.#environment().appPath;
  }

  getPath(name: AppPathName): string {
    const override = this.#pathOverrides.get(name);
    return override ?? resolveAppPath(name, { ...this.#environment(), appName: this.getName() });
  }

  /** Throws {@link InvalidArgumentError} on an unknown name or a relative path, like Electron. */
  setPath(name: AppPathName, path: string): void {
    if (!isAppPathName(name)) {
      throw new InvalidArgumentError(`Failed to set '${name}' path: unknown path name`);
    }
    if (!isAbsolute(path)) {
      throw new InvalidArgumentError(`Failed to set '${name}' path: path must be absolute`);
    }
    this.#pathOverrides.set(name, path);
  }

  /** Without `path`, pins `logs` to the platform default. */
  setAppLogsPath(path?: string): void {
    this.#pathOverrides.delete('logs');
    this.setPath('logs', path ?? this.getPath('logs'));
  }

  /** A normalized BCP-47 tag. */
  getLocale(): string {
    return this.#environment().locale;
  }

  /** The system locale; for Bunmaska this matches {@link getLocale}. */
  getSystemLocale(): string {
    return this.#environment().locale;
  }

  /** Two-letter country/region code of the current locale, or `''`. */
  getLocaleCountryCode(): string {
    return localeCountryCode(this.#environment().locale);
  }

  /** Most-preferred first. */
  getPreferredSystemLanguages(): string[] {
    return this.#environment().preferredLanguages;
  }

  /** `false` under the dev runner. */
  get isPackaged(): boolean {
    return this.#environment().isPackaged;
  }

  get applicationMenu(): Menu | null {
    return Menu.getApplicationMenu();
  }

  set applicationMenu(menu: Menu | null) {
    Menu.setApplicationMenu(menu);
  }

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

  /** No-op where the platform has no standard about panel. */
  showAboutPanel(): void {
    nativeApp().showAboutPanel?.();
  }

  /** Inert, warned once: the about panel cannot be customized. */
  setAboutPanelOptions(_options: Readonly<Record<string, unknown>>): void {
    warnInert('app.setAboutPanelOptions');
  }

  /** The launch switches plus appended ones, read back but never applied (Chromium's own). */
  get commandLine(): CommandLine {
    this.#commandLine ??= new CommandLine(process.argv);
    return this.#commandLine;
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

  /** `undefined` off macOS. */
  get dock(): Dock | undefined {
    return getDock();
  }

  /** Always cached for {@link getBadgeCount}; returns whether the dock showed it (macOS only). */
  setBadgeCount(count = 0): boolean {
    this.#badgeCount = count;
    return displayBadgeCount(count);
  }

  getBadgeCount(): number {
    return this.#badgeCount;
  }

  get badgeCount(): number {
    return this.#badgeCount;
  }

  set badgeCount(count: number) {
    this.setBadgeCount(count);
  }

  /** Destroys every window without asking, emits `quit` (not `before-quit` or `will-quit`), exits. */
  exit(exitCode = 0): void {
    exitApp(this, exitCode, (code) => this.#exitProcess(code));
  }

  /** Takes effect when the current instance exits. */
  relaunch(options?: { args?: string[]; execPath?: string }): void {
    const env = this.#environment();
    const execPath = options?.execPath ?? env.execPath;
    env.relaunch(execPath, options?.args ?? process.argv.slice(1));
  }

  /** `false` when another instance holds the lock; it receives this argv/cwd asynchronously. */
  requestSingleInstanceLock(additionalData: unknown = undefined): boolean {
    return requestAppInstanceLock(this, additionalData);
  }

  hasSingleInstanceLock(): boolean {
    return hasAppInstanceLock(this);
  }

  releaseSingleInstanceLock(): void {
    releaseAppInstanceLock(this);
  }

  /** Electron's quit sequence (app-lifecycle.ts): any of its events, or a window, can cancel it. */
  quit(exitCode = 0): void {
    quitApp(this, exitCode, (code) => this.#exitProcess(code));
  }

  #exitProcess(code: number): void {
    exitAfterAppHandOff(this, () => this.#environment().exit(code));
  }
}

/** @internal */
export const setAppEnvironmentForTesting = (target: App, env: AppEnvironment): void =>
  testAccess.setEnvironment(target, env);

/** @internal Keeps the lifecycle wiring: ready state, hooks and `ready`/quit listeners. */
export const resetAppForTesting = (target: App): void => testAccess.reset(target);

export const app = new App();

installAppHooks({
  quit: () => app.quit(),
  showAboutPanel: () => app.showAboutPanel(),
  name: () => app.name,
});
