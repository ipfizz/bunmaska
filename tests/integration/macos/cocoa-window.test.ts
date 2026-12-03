import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { createMacOSApplication } from '../../../src/main/platform/macos/cocoa-backend';
import { msgSendPtr, msgSendPtrPtr } from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { nsWindowTitled, waitFor } from '../../helpers/macos-window';

const sel = (name: string): bigint => cocoa().selectors.get(name);

describe.skipIf(currentPlatform() !== 'macos')('MacOSWindow', () => {
  test('a sheet takes key status without a blur, as in Electron', async () => {
    const app = createMacOSApplication();
    app.start();
    try {
      const win = app.createWindow({ width: 320, height: 240, title: 'sheet-focus', show: false });
      const events: string[] = [];
      win.onWindowEvent('focus', () => events.push('focus'));
      win.onWindowEvent('blur', () => events.push('blur'));
      win.show();
      await waitFor(() => events.length > 0);
      expect(events).toEqual(['focus']);
      const window = nsWindowTitled('sheet-focus');
      const alert = cocoa().msgSend(
        cocoa().msgSend(cocoa().classes.get('NSAlert'), sel('alloc')),
        sel('init'),
      );
      msgSendPtrPtr(alert, sel('beginSheetModalForWindow:completionHandler:'), window, 0n);
      await waitFor(() => !win.isFocused());
      await Bun.sleep(100);
      expect(win.isFocused()).toBe(false);
      expect(events).toEqual(['focus']);
      msgSendPtr(window, sel('endSheet:'), cocoa().msgSend(window, sel('attachedSheet')));
      cocoa().msgSend(alert, sel('release'));
      win.destroy();
    } finally {
      app.quit();
    }
  });

  test("close() answers a page dialog's sheet and closes the window", async () => {
    const app = createMacOSApplication();
    app.start();
    try {
      const win = app.createWindow({ width: 320, height: 240, title: 'sheet-close', show: true });
      win.webContents.loadHTML(
        "<script>setTimeout(() => { document.title = String(confirm('Discard changes?')); })</script>",
        'about:blank',
      );
      const window = nsWindowTitled('sheet-close');
      await waitFor(() => cocoa().msgSend(window, sel('attachedSheet')) !== 0n);
      expect(cocoa().msgSend(window, sel('attachedSheet'))).not.toBe(0n);
      let closed = 0;
      win.onClosed(() => {
        closed += 1;
      });
      win.close();
      await waitFor(() => closed > 0);
      expect(closed).toBe(1);
    } finally {
      app.quit();
    }
  });
});
