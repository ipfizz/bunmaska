import { nativeApp } from '../native-app';

/** Electron's `app.dock`; `undefined` off macOS. */
export type Dock = {
  /** An empty string clears the badge. */
  setBadge(text: string): void;
  getBadge(): string;
  /** `critical` bounces until the app is focused. */
  bounce(type?: 'critical' | 'informational'): void;
  /** The `accessory` activation policy: no Dock icon, no menu bar of its own. */
  hide(): void;
  /** The `regular` activation policy. */
  show(): Promise<void>;
  /** Whether the activation policy is `regular`. */
  isVisible(): boolean;
};

export const getDock = (): Dock | undefined => {
  const appKit = nativeApp().appKit;
  if (appKit === undefined) {
    return undefined;
  }
  return {
    setBadge: (text) => appKit.setDockBadge(text),
    getBadge: () => appKit.getDockBadge(),
    bounce: (type) => appKit.bounceDock(type === 'critical'),
    hide: () => appKit.setActivationPolicy('accessory'),
    show: async () => appKit.setActivationPolicy('regular'),
    isVisible: () => appKit.activationPolicy() === 'regular',
  };
};

/** Returns whether the badge was actually shown. */
export const displayBadgeCount = (count: number): boolean => {
  const appKit = nativeApp().appKit;
  if (appKit === undefined) {
    return false;
  }
  appKit.setDockBadge(count === 0 ? '' : String(count));
  return true;
};
