import { nsStringToString } from '../../src/main/platform/macos/cocoa-foundation';
import { msgSendI64 } from '../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../src/main/platform/macos/cocoa-runtime';
import type { NativeWindow } from '../../src/main/platform/native';

/** The NSWindow in NSApp's window list with this title, or 0n. */
export const nsWindowTitled = (title: string): bigint => {
  const rt = cocoa();
  const app = rt.msgSend(rt.classes.get('NSApplication'), rt.selectors.get('sharedApplication'));
  const windows = rt.msgSend(app, rt.selectors.get('windows'));
  const count = rt.msgSend(windows, rt.selectors.get('count'));
  for (let i = 0n; i < count; i += 1n) {
    const window = msgSendI64(windows, rt.selectors.get('objectAtIndex:'), i);
    if (nsStringToString(rt.msgSend(window, rt.selectors.get('title'))) === title) {
      return window;
    }
  }
  return 0n;
};

/** The WKWebView of the window titled `title`: its content view's subview. */
export const webViewTitled = (title: string): bigint => {
  const rt = cocoa();
  const content = rt.msgSend(nsWindowTitled(title), rt.selectors.get('contentView'));
  return rt.msgSend(
    rt.msgSend(content, rt.selectors.get('subviews')),
    rt.selectors.get('firstObject'),
  );
};

/** Polls `predicate` while the pump runs, for at most `ms`. */
export const waitFor = async (predicate: () => boolean, ms = 3_000): Promise<void> => {
  const deadline = performance.now() + ms;
  while (!predicate() && performance.now() < deadline) {
    await Bun.sleep(20);
  }
};

/** Load `html` and resolve once the page has finished loading. */
export const loadPage = (win: NativeWindow, html: string): Promise<void> =>
  new Promise((resolve) => {
    win.webContents.onNavigation((event) => {
      if (event.type === 'did-finish-load') {
        resolve();
      }
    });
    win.webContents.loadHTML(html, 'about:blank');
  });
