import { describe, expect, test } from 'bun:test';
import { createLinuxApplication } from '../../../src/main/platform/linux/linux-backend';
import { pumpUntil } from '../../helpers/gtk-pump';
import { requireGtkDisplay } from '../../helpers/require-gtk-display';

// CI runs under LANG=C, so this proves the file printer is found and read, not a translated name.
describe.skipIf(process.platform !== 'linux')('printToPDF over a real WebKitGTK view', () => {
  test('resolves the PDF bytes of the loaded page', async () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({ width: 400, height: 300, title: 'Print', show: true });
    try {
      let loaded = false;
      window.webContents.onNavigation((event) => {
        loaded ||= event.type === 'did-finish-load';
      });
      window.webContents.loadHTML('<!doctype html><p>printed</p>', 'about:blank');
      await pumpUntil(() => loaded, 20_000);
      expect(loaded).toBe(true);

      const pdf = await window.webContents.printToPDF();

      expect(new TextDecoder().decode(pdf.subarray(0, 5))).toBe('%PDF-');
    } finally {
      window.close();
      app.quit();
    }
  });
});
