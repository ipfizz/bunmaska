import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import {
  msgSendI64,
  msgSendReturnsI64,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';

if (currentPlatform() === 'macos') {
  describe('msgSendI64 - one-extra-i64-arg variant', () => {
    test('passes the integer through, sign included: [NSNumber integerValue] reads it back', () => {
      const rt = cocoa();
      for (const value of [42n, -123n]) {
        const number = msgSendI64(
          rt.classes.get('NSNumber'),
          rt.selectors.get('numberWithInteger:'),
          value,
        );
        expect(msgSendReturnsI64(number, rt.selectors.get('integerValue'))).toBe(value);
      }
    });
  });
}
