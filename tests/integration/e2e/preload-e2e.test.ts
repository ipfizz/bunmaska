import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import type { NativeWebContents } from '../../../src/main/platform/native';
import {
  loadHtml,
  type NativeAppFixture,
  sentOn,
  startNativeApp,
} from '../../helpers/native-app-fixture';
import { pumpUntil } from '../../helpers/pump';

// webPreferences.preload runs at document start in the isolated world, after the bridge: it
// records whether `__bunmaska` was already there and reports it on a 'go' from main.
const PRELOAD = [
  'window.__bunmaskaPreloadRan = true;',
  'window.__bunmaskaBridgeAtPreload = typeof window.__bunmaska !== "undefined";',
  "window.__bunmaska.on('go', function () {",
  "  window.__bunmaska.send('preload-check', window.__bunmaskaPreloadRan === true, window.__bunmaskaBridgeAtPreload === true);",
  '});',
].join('\n');

if (currentPlatform() === 'macos' || currentPlatform() === 'linux') {
  describe('webPreferences.preload end-to-end over a real webview', () => {
    let fixture: NativeAppFixture;
    let contents: NativeWebContents;
    const received: string[] = [];

    beforeAll(async () => {
      fixture = startNativeApp();
      contents = fixture.open({
        width: 400,
        height: 300,
        title: 'preload',
        show: true,
        preloadScript: PRELOAD,
      }).webContents;
      contents.onRendererEnvelope((json) => received.push(json));
      await loadHtml(contents, '<!doctype html><html><body>preload</body></html>');
    }, 30000);

    afterAll(() => fixture.stop());

    test('user preload runs at document-start with the bridge already installed', async () => {
      await pumpUntil(() => {
        contents.sendEnvelopeToRenderer(JSON.stringify({ kind: 'send', channel: 'go', args: [] }));
        return sentOn(received, 'preload-check') !== undefined;
      }, 8000);
      // [the preload ran, the bridge was there when it did]
      expect(sentOn(received, 'preload-check')).toEqual([true, true]);
    });
  });
}
