import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { PowerSaveBlockerImpl } from '../../../src/main/api/power-save-blocker';
import { windowsPowerSaveBlockerBackend } from '../../../src/main/platform/windows/windows-power-save-blocker';

describe.skipIf(currentPlatform() !== 'windows')('Windows powerSaveBlocker backend', () => {
  test('the public registry starts/stops over the real backend', () => {
    const blocker = new PowerSaveBlockerImpl(windowsPowerSaveBlockerBackend);
    const id = blocker.start('prevent-app-suspension');
    expect(blocker.isStarted(id)).toBe(true);
    expect(blocker.stop(id)).toBe(true);
    expect(blocker.isStarted(id)).toBe(false);
    // A second stop of the same id is false (already stopped).
    expect(blocker.stop(id)).toBe(false);
  });
});
