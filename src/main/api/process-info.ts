// Electron's process info functions on main's `process`, in Electron's shapes and units (KB).

import { readFileSync } from 'node:fs';
import { freemem, release, totalmem } from 'node:os';
import { currentPlatform, type Platform } from '../../common/platform';

const SYSTEM_VERSION_PLIST = '/System/Library/CoreServices/SystemVersion.plist';

/**
 * The OS version Electron reports: macOS's product version in three parts (`15.5.0`), Windows'
 * build version (`10.0.22631`), Linux's kernel version (`6.8.0`).
 */
export const systemVersion = (
  platform: Platform,
  readPlist: () => string,
  kernelRelease: string,
): string => {
  if (platform === 'macos') {
    try {
      const found = /<key>ProductVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(readPlist());
      if (found?.[1] !== undefined) {
        return [...found[1].trim().split('.'), '0', '0'].slice(0, 3).join('.');
      }
    } catch {
      // An unreadable plist leaves the kernel release, which is still a version.
    }
    return kernelRelease;
  }
  return platform === 'linux'
    ? (/^\d+\.\d+\.\d+/.exec(kernelRelease)?.[0] ?? kernelRelease)
    : kernelRelease;
};

const kb = (bytes: number): number => Math.round(bytes / 1024);

/** Adds the functions to `proc`; `getCPUUsage` measures from its previous call (the first is 0). */
export const installProcessInfo = (proc: Record<string, unknown>): void => {
  let last: { readonly at: number; readonly cpu: NodeJS.CpuUsage } | undefined;
  Object.assign(proc, {
    getSystemVersion: (): string =>
      systemVersion(currentPlatform(), () => readFileSync(SYSTEM_VERSION_PLIST, 'utf8'), release()),
    getSystemMemoryInfo: () => ({ total: kb(totalmem()), free: kb(freemem()) }),
    getProcessMemoryInfo: async () => {
      const { rss } = process.memoryUsage();
      return { residentSet: kb(rss), private: kb(rss), shared: 0 };
    },
    getCPUUsage: () => {
      const now = { at: performance.now(), cpu: process.cpuUsage() };
      const before = last ?? now;
      const usedMs = (now.cpu.user + now.cpu.system - before.cpu.user - before.cpu.system) / 1000;
      const wallMs = now.at - before.at;
      last = now;
      return {
        percentCPUUsage: wallMs > 0 ? (usedMs / wallMs) * 100 : 0,
        cumulativeCPUUsage: (now.cpu.user + now.cpu.system) / 1e6,
        idleWakeupsPerSecond: 0,
      };
    },
    getCreationTime: (): number => Math.round(performance.timeOrigin),
    getHeapStatistics: () => {
      const { heapTotal, heapUsed, external } = process.memoryUsage();
      return {
        totalHeapSize: kb(heapTotal),
        totalHeapSizeExecutable: 0,
        totalPhysicalSize: kb(heapTotal),
        totalAvailableSize: kb(heapTotal - heapUsed),
        usedHeapSize: kb(heapUsed),
        heapSizeLimit: kb(heapTotal),
        mallocedMemory: kb(external),
        peakMallocedMemory: kb(external),
        doesZapGarbage: false,
      };
    },
  });
};
