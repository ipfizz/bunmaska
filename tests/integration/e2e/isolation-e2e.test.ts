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

// The bridge and preload run in the isolated world: the preload sees `__bunmaska`, while the
// page world, which shares only the DOM, does not. The preload relays the page's DOM probe.
const ISOLATED_PRELOAD = [
  "window.__bunmaska.on('iso-typeof-req', function () {",
  "  window.__bunmaska.send('iso-typeof', typeof window.__bunmaska);",
  '});',
  "document.addEventListener('bunmaska-page-typeof', function (e) {",
  "  window.__bunmaska.send('page-typeof', e.detail);",
  '});',
].join('\n');

const PAGE = `<!doctype html><html><body><script>
document.dispatchEvent(new CustomEvent('bunmaska-page-typeof', { detail: typeof window.__bunmaska }));
</script></body></html>`;

if (currentPlatform() === 'macos' || currentPlatform() === 'linux') {
  describe('context isolation end-to-end over a real webview', () => {
    let fixture: NativeAppFixture;
    let contents: NativeWebContents;
    const received: string[] = [];

    beforeAll(async () => {
      fixture = startNativeApp();
      contents = fixture.open({
        width: 400,
        height: 300,
        title: 'isolation',
        show: true,
        preloadScript: ISOLATED_PRELOAD,
      }).webContents;
      contents.onRendererEnvelope((json) => received.push(json));
      await loadHtml(contents, PAGE);
    }, 30000);

    afterAll(() => fixture.stop());

    test('isolated world sees __bunmaska as object; page world sees undefined', async () => {
      await pumpUntil(() => {
        contents.sendEnvelopeToRenderer(
          JSON.stringify({ kind: 'send', channel: 'iso-typeof-req', args: [] }),
        );
        return sentOn(received, 'iso-typeof') !== undefined;
      }, 8000);
      expect(sentOn(received, 'iso-typeof')).toEqual(['object']);
      expect(sentOn(received, 'page-typeof')).toEqual(['undefined']);
    });
  });
}
