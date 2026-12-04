import { expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { probeOutput, runProbe } from '../../helpers/probe';

test.skipIf(currentPlatform() !== 'windows')(
  'a throwing WndProc handler never unwinds into native code and surfaces as uncaught',
  async () => {
    const probe = await runProbe(
      [process.execPath, 'run', `${import.meta.dir}/fixtures/native-callback-throw-probe.ts`],
      { timeoutMs: 15000 },
    );
    expect(probe.code, probeOutput(probe)).toBe(0);
    expect(JSON.parse(probe.stdout.trim().split('\n').at(-1) ?? '{}')).toEqual({
      uncaught: ['message window', 'frame proc'],
    });
  },
  20000,
);
