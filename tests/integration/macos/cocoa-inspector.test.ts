import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { createMacOSApplication } from '../../../src/main/platform/macos/cocoa-backend';
import { msgSendReturnsU8 } from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { nsWindowTitled, waitFor } from '../../helpers/macos-window';

/** The private `_developerExtrasEnabled` and `-[_WKInspector isVisible]` of the titled window's view. */
const inspectorState = (title: string): { extras: number; visible: number } => {
  const rt = cocoa();
  const webview = rt.msgSend(nsWindowTitled(title), rt.selectors.get('contentView'));
  const preferences = rt.msgSend(
    rt.msgSend(webview, rt.selectors.get('configuration')),
    rt.selectors.get('preferences'),
  );
  const inspector = rt.msgSend(webview, rt.selectors.get('_inspector'));
  return {
    extras: msgSendReturnsU8(preferences, rt.selectors.get('_developerExtrasEnabled')),
    visible: msgSendReturnsU8(inspector, rt.selectors.get('isVisible')),
  };
};

describe.skipIf(currentPlatform() !== 'macos')('the Web Inspector', () => {
  test('stays off until openDevTools turns it on, and closeDevTools hides it', async () => {
    const app = createMacOSApplication();
    app.start();
    try {
      const win = app.createWindow({ width: 320, height: 240, title: 'inspector', show: true });
      win.webContents.loadHTML('<p>inspect me</p>', 'about:blank');
      expect(inspectorState('inspector')).toEqual({ extras: 0, visible: 0 });
      win.webContents.openDevTools();
      await waitFor(() => inspectorState('inspector').visible === 1);
      expect(inspectorState('inspector')).toEqual({ extras: 1, visible: 1 });
      win.webContents.closeDevTools();
      await waitFor(() => inspectorState('inspector').visible === 0);
      expect(inspectorState('inspector').visible).toBe(0);
      win.destroy();
    } finally {
      app.quit();
    }
  });
});
