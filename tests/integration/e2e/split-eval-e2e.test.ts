import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import type { NativeWebContents } from '../../../src/main/platform/native';
import {
  loadHtml,
  type NativeAppFixture,
  sentOn,
  startNativeApp,
} from '../../helpers/native-app-fixture';
import { pumpUntil, withDeadline } from '../../helpers/pump';

// The public executeJavaScript runs in the page world (Electron's semantics), the bridge's
// dispatch in the isolated world: each world's globals stay invisible to the other.
const ISOLATED_PRELOAD = [
  'window.__isoMarker = "from-isolated";',
  "window.__bunmaska.on('report', function () {",
  "  window.__bunmaska.send('report-result', window.__isoMarker, typeof window.__pageMarker);",
  '});',
].join('\n');

if (currentPlatform() === 'macos' || currentPlatform() === 'linux') {
  describe('split eval semantics over a real webview', () => {
    let fixture: NativeAppFixture;
    let contents: NativeWebContents;
    const received: string[] = [];

    beforeAll(async () => {
      fixture = startNativeApp();
      contents = fixture.open({
        width: 400,
        height: 300,
        title: 'split-eval',
        show: true,
        preloadScript: ISOLATED_PRELOAD,
      }).webContents;
      contents.onRendererEnvelope((json) => received.push(json));
      await loadHtml(contents, '<!doctype html><html><body>split</body></html>');
    }, 30000);

    afterAll(() => fixture.stop());

    test('page-world and isolated-world globals stay invisible to each other', async () => {
      const page = contents.executeJavaScript(
        '(window.__pageMarker = "from-page", [window.__pageMarker, typeof window.__isoMarker])',
      );
      expect(await withDeadline(page, 8000, 'the page script')).toEqual(['from-page', 'undefined']);
      await pumpUntil(() => {
        contents.sendEnvelopeToRenderer(
          JSON.stringify({ kind: 'send', channel: 'report', args: [] }),
        );
        return sentOn(received, 'report-result') !== undefined;
      }, 8000);
      expect(sentOn(received, 'report-result')).toEqual(['from-isolated', 'undefined']);
    });
  });
}
