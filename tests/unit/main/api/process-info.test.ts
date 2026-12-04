import { describe, expect, test } from 'bun:test';
import { installProcessInfo, systemVersion } from '../../../../src/main/api/process-info';

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>ProductName</key><string>macOS</string>
  <key>ProductVersion</key>
  <string>15.5</string>
</dict></plist>`;

describe('systemVersion', () => {
  test("macOS reports its product version in three parts, as Electron's does", () => {
    expect(systemVersion('macos', () => PLIST, '24.5.0')).toBe('15.5.0');
  });

  test('Windows reports its build version and Linux its kernel version', () => {
    expect(systemVersion('windows', () => '', '10.0.22631')).toBe('10.0.22631');
    expect(systemVersion('linux', () => '', '6.8.0-45-generic')).toBe('6.8.0');
  });

  test('macOS falls back to the kernel release when the plist cannot be read', () => {
    expect(
      systemVersion(
        'macos',
        () => {
          throw new Error('missing');
        },
        '24.5.0',
      ),
    ).toBe('24.5.0');
  });
});

describe('installProcessInfo', () => {
  test("gives main's process Electron's info functions in their shapes", async () => {
    const proc: Record<string, unknown> = {};
    installProcessInfo(proc);
    const fn = (name: string) => proc[name] as () => unknown;
    expect(fn('getSystemVersion')()).toMatch(/^\d+\.\d+\.\d+/);
    expect(fn('getSystemMemoryInfo')()).toEqual({
      total: expect.any(Number),
      free: expect.any(Number),
    });
    expect(await (fn('getProcessMemoryInfo')() as Promise<unknown>)).toEqual({
      residentSet: expect.any(Number),
      private: expect.any(Number),
      shared: expect.any(Number),
    });
    expect((fn('getCPUUsage')() as { percentCPUUsage: number }).percentCPUUsage).toBe(0);
    expect(fn('getCreationTime')()).toBeGreaterThan(0);
    expect(fn('getHeapStatistics')()).toEqual(
      expect.objectContaining({ usedHeapSize: expect.any(Number) }),
    );
  });
});
