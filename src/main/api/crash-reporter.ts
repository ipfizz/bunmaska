import { warnInert } from '../member-shims';

export type CrashReport = { readonly date: Date; readonly id: string };

const parameters = new Map<string, string>();

/** Electron's `crashReporter`, inert: Bunmaska collects no crash reports, so none ever exist. */
export const crashReporter = {
  start(_options: Readonly<Record<string, unknown>>): void {
    warnInert('crashReporter.start');
  },
  getLastCrashReport(): CrashReport | null {
    return null;
  },
  getUploadedReports(): CrashReport[] {
    return [];
  },
  getUploadToServer(): boolean {
    return false;
  },
  setUploadToServer: (_uploadToServer: boolean): void => undefined,
  addExtraParameter(key: string, value: string): void {
    parameters.set(key, value);
  },
  removeExtraParameter(key: string): void {
    parameters.delete(key);
  },
  getParameters(): Record<string, string> {
    return Object.fromEntries(parameters);
  },
};
