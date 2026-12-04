import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { loadWebKit } from '../../../src/main/platform/macos/cocoa-webkit';

if (currentPlatform() === 'macos') {
  describe('loadWebKit', () => {
    test('makes the WebKit classes resolvable, and repeating it is safe', () => {
      loadWebKit();
      loadWebKit();
      for (const name of ['WKWebView', 'WKWebViewConfiguration', 'WKUserContentController']) {
        expect(cocoa().classes.get(name)).not.toBe(0n);
      }
    });
  });
}
