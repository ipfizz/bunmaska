import { expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { probeOutput, runProbe } from '../../helpers/probe';

test.skipIf(currentPlatform() !== 'macos')(
  'a throwing IMP or Block never unwinds through native frames and surfaces as uncaught',
  async () => {
    const probe = await runProbe(
      [process.execPath, 'run', `${import.meta.dir}/fixtures/native-callback-throw-probe.ts`],
      { timeoutMs: 15000 },
    );
    expect(probe.code, probeOutput(probe)).toBe(0);
    expect(JSON.parse(probe.stdout.trim().split('\n').at(-1) ?? '{}')).toEqual({
      voidCalls: 2,
      boolResult: 1,
      objectResult: '0',
      escaped: [],
      uncaught: ['void 1', 'void 2', 'bool', 'object', 'block'],
    });
  },
  20000,
);
