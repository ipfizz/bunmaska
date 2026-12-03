import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import {
  msgSendF64,
  msgSendReturnsF64,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';

if (currentPlatform() === 'macos') {
  describe('msgSendF64 - one-extra-f64-arg variant', () => {
    test('passes the double through: [NSDate dateWithTimeIntervalSinceNow:] reads it back', () => {
      const rt = cocoa();
      const date = msgSendF64(
        rt.classes.get('NSDate'),
        rt.selectors.get('dateWithTimeIntervalSinceNow:'),
        100.5,
      );
      expect(msgSendReturnsF64(date, rt.selectors.get('timeIntervalSinceNow'))).toBeCloseTo(
        100.5,
        0,
      );
    });
  });
}
