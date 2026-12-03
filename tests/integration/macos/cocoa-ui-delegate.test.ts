import { dlopen, FFIType } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import type { NativePermissionRequest } from '../../../src/main/platform/native';
import { createMacOSApplication } from '../../../src/main/platform/macos/cocoa-backend';
import { type BlockArg, makeOneShotBlock } from '../../../src/main/platform/macos/cocoa-block';
import { nsString } from '../../../src/main/platform/macos/cocoa-foundation';
import {
  msgSendI64,
  msgSendInitWithContentRect,
  msgSendPtr,
  msgSendPtr3,
  msgSendPtr4,
  msgSendPtrI64,
  msgSendReturnsI64,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { defineObjcClass } from '../../../src/main/platform/macos/cocoa-runtime-class';
import { createUIDelegate } from '../../../src/main/platform/macos/cocoa-ui-delegate';
import { type Handle, LIBOBJC_PATH } from '../../../src/main/platform/macos/objc';
import { loadPage, nsWindowTitled } from '../../helpers/macos-window';

let request: Handle = 0n;
let actionClass: Handle | undefined;
let menuObserverClass: Handle | undefined;

/** A stand-in `WKNavigationAction` whose `-request` targets `url`, with no modifier keys. */
const navigationAction = (url: string): Handle => {
  const rt = cocoa();
  actionClass ??= defineObjcClass('BunmaskaTestNavigationAction', 'NSObject', [
    { selector: 'request', typeEncoding: '@@:', args: [], returns: 'object', impl: () => request },
    { selector: 'modifierFlags', typeEncoding: 'Q@:', args: [], returns: 'object', impl: () => 0n },
  ]);
  const nsUrl = msgSendPtr(
    rt.classes.get('NSURL'),
    rt.selectors.get('URLWithString:'),
    nsString(url),
  );
  request = msgSendPtr(rt.classes.get('NSURLRequest'), rt.selectors.get('requestWithURL:'), nsUrl);
  rt.msgSend(request, rt.selectors.get('retain'));
  return rt.msgSend(rt.msgSend(actionClass, rt.selectors.get('alloc')), rt.selectors.get('init'));
};

let frameRequest: Handle = 0n;
let frameClass: Handle | undefined;

/** A stand-in main-frame `WKFrameInfo` whose `-request` targets `url`. */
const frameInfo = (url: string): Handle => {
  const rt = cocoa();
  frameClass ??= defineObjcClass('BunmaskaTestFrameInfo', 'NSObject', [
    {
      selector: 'request',
      typeEncoding: '@@:',
      args: [],
      returns: 'object',
      impl: () => frameRequest,
    },
    { selector: 'isMainFrame', typeEncoding: 'c@:', args: [], returns: 'bool', impl: () => 1 },
  ]);
  const nsUrl = msgSendPtr(
    rt.classes.get('NSURL'),
    rt.selectors.get('URLWithString:'),
    nsString(url),
  );
  frameRequest = msgSendPtr(
    rt.classes.get('NSURLRequest'),
    rt.selectors.get('requestWithURL:'),
    nsUrl,
  );
  rt.msgSend(frameRequest, rt.selectors.get('retain'));
  return rt.msgSend(rt.msgSend(frameClass, rt.selectors.get('alloc')), rt.selectors.get('init'));
};

const MEDIA =
  'webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:';

const ALERT = 'webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:';
const CONFIRM = 'webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:';
const OPEN = 'webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:';

/** Send a panel selector with a completion block; resolves with the block's argument. */
const runPanel = (selector: string, webView: Handle, argTypes: FFIType[]): Promise<BlockArg> =>
  new Promise((resolve) => {
    const delegate = createUIDelegate({
      onClose: () => undefined,
      onWindowOpen: () => 0n,
      onPermissionRequest: (_request, decide) => decide(undefined),
    });
    const done = makeOneShotBlock((arg = null) => resolve(arg), argTypes);
    const sel = cocoa().selectors.get(selector);
    // The second argument is the message NSString, or the WKOpenPanelParameters (nil here).
    const second = selector === OPEN ? 0n : nsString('Sure?');
    msgSendPtr4(delegate.handle, sel, webView, second, 0n, done);
  });

const withDeadline = <T>(promise: Promise<T>, ms: number): Promise<T | 'timeout'> =>
  Promise.race([promise, Bun.sleep(ms).then(() => 'timeout' as const)]);

if (currentPlatform() === 'macos') {
  describe('BunmaskaUIDelegate', () => {
    test('alert, confirm and file input with no window reply at once as cancelled', async () => {
      expect(await withDeadline(runPanel(ALERT, 0n, []), 2000)).toBe(null);
      expect(await withDeadline(runPanel(CONFIRM, 0n, [FFIType.u8]), 2000)).toBe(0);
      expect(await withDeadline(runPanel(OPEN, 0n, [FFIType.u64]), 2000)).toBe(0n);
    });

    test('confirm shows a sheet on the web view window and replies with the clicked button', async () => {
      const rt = cocoa();
      const app = createMacOSApplication();
      app.start();
      const window = msgSendInitWithContentRect(
        rt.msgSend(rt.classes.get('NSWindow'), rt.selectors.get('alloc')),
        rt.selectors.get('initWithContentRect:styleMask:backing:defer:'),
        [100, 100, 400, 300],
        1n,
        2n,
        false,
      );
      try {
        msgSendPtr(window, rt.selectors.get('makeKeyAndOrderFront:'), 0n);
        const webView = rt.msgSend(window, rt.selectors.get('contentView'));
        const reply = runPanel(CONFIRM, webView, [FFIType.u8]);
        const sheet = rt.msgSend(window, rt.selectors.get('attachedSheet'));
        expect(sheet).not.toBe(0n);
        msgSendPtrI64(window, rt.selectors.get('endSheet:returnCode:'), sheet, 1000n);
        expect(await withDeadline(reply, 5000)).toBe(1);
      } finally {
        rt.msgSend(window, rt.selectors.get('close'));
        app.quit();
      }
    });

    test('a page confirm() gets a sheet from WebKit and sees the answer', async () => {
      const rt = cocoa();
      const app = createMacOSApplication();
      app.start();
      const win = app.createWindow({ width: 400, height: 300, title: 'confirm', show: true });
      try {
        win.webContents.loadHTML(
          '<script>setTimeout(() => { document.title = String(confirm("sure?")); }, 0)</script>',
          'about:blank',
        );
        const nsApp = rt.msgSend(
          rt.classes.get('NSApplication'),
          rt.selectors.get('sharedApplication'),
        );
        let host = 0n;
        let sheet = 0n;
        for (let waited = 0; sheet === 0n && waited < 5000; waited += 50) {
          await Bun.sleep(50);
          // Re-read each tick: the array is autoreleased and the pump drains the pool.
          const windows = rt.msgSend(nsApp, rt.selectors.get('windows'));
          const count = msgSendReturnsI64(windows, rt.selectors.get('count'));
          for (let i = 0n; i < count && sheet === 0n; i += 1n) {
            host = msgSendI64(windows, rt.selectors.get('objectAtIndex:'), i);
            sheet = rt.msgSend(host, rt.selectors.get('attachedSheet'));
          }
        }
        expect(sheet).not.toBe(0n);
        msgSendPtrI64(host, rt.selectors.get('endSheet:returnCode:'), sheet, 1000n);
        let title: unknown = '';
        for (let waited = 0; title !== 'true' && waited < 5000; waited += 50) {
          await Bun.sleep(50);
          title = await win.webContents.executeJavaScript('document.title');
        }
        expect(title).toBe('true');
      } finally {
        win.close();
        app.quit();
      }
    });

    test('a page alert() in a window nobody can see runs app-modal and is answered', async () => {
      const rt = cocoa();
      const app = createMacOSApplication();
      app.start();
      const nsApp = rt.msgSend(
        rt.classes.get('NSApplication'),
        rt.selectors.get('sharedApplication'),
      );
      const objc = dlopen(LIBOBJC_PATH, {
        objc_msgSend: {
          args: [FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.f64, FFIType.u64],
          returns: FFIType.void,
        },
      });
      // Stands in for the user's click: fires only inside a modal session.
      const modalMode = msgSendPtr(
        rt.classes.get('NSArray'),
        rt.selectors.get('arrayWithObject:'),
        nsString('NSModalPanelRunLoopMode'),
      );
      objc.symbols.objc_msgSend(
        nsApp,
        rt.selectors.get('performSelector:withObject:afterDelay:inModes:'),
        rt.selectors.get('abortModal'),
        0n,
        0.3,
        modalMode,
      );
      const win = app.createWindow({ width: 320, height: 240, title: 'hidden', show: false });
      try {
        win.webContents.loadHTML(
          '<script>setTimeout(() => { alert("hi"); document.title = "answered"; })</script>',
          'about:blank',
        );
        let title: unknown = '';
        for (let waited = 0; title !== 'answered' && waited < 5000; waited += 50) {
          await Bun.sleep(50);
          title = await win.webContents.executeJavaScript('document.title');
        }
        expect(title).toBe('answered');
        expect(win.isVisible()).toBe(false);
      } finally {
        msgSendPtr3(
          rt.classes.get('NSObject'),
          rt.selectors.get('cancelPreviousPerformRequestsWithTarget:selector:object:'),
          nsApp,
          rt.selectors.get('abortModal'),
          0n,
        );
        objc.close();
        win.destroy();
        app.quit();
      }
    });

    test("a right-click shows no WebKit menu, and the page's contextmenu event still fires", async () => {
      const rt = cocoa();
      const sel = (name: string): Handle => rt.selectors.get(name);
      const app = createMacOSApplication();
      app.start();
      const perform = dlopen(LIBOBJC_PATH, {
        objc_msgSend: {
          args: [FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.f64, FFIType.u64],
          returns: FFIType.void,
        },
      });
      // +[NSEvent mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:]
      const mouse = dlopen(LIBOBJC_PATH, {
        objc_msgSend: {
          args: [
            ...[FFIType.u64, FFIType.u64, FFIType.u64, FFIType.f64, FFIType.f64, FFIType.u64],
            ...[FFIType.f64, FFIType.i64, FFIType.u64, FFIType.i64, FFIType.i64, FFIType.f32],
          ],
          returns: FFIType.u64,
        },
      });
      const trackingMode = msgSendPtr(
        rt.classes.get('NSArray'),
        sel('arrayWithObject:'),
        nsString('NSEventTrackingRunLoopMode'),
      );
      rt.msgSend(trackingMode, sel('retain'));
      const menus: bigint[] = [];
      menuObserverClass ??= defineObjcClass('BunmaskaTestMenuObserver', 'NSObject', [
        {
          selector: 'menuBegan:',
          typeEncoding: 'v@:@',
          args: ['object'],
          impl: (_self, _cmd, note) => {
            const menu = rt.msgSend(note, sel('object'));
            menus.push(msgSendReturnsI64(menu, sel('numberOfItems')));
            // Ends the menu's own loop, so a regression fails instead of hanging.
            perform.symbols.objc_msgSend(
              menu,
              sel('performSelector:withObject:afterDelay:inModes:'),
              sel('cancelTracking'),
              0n,
              0.1,
              trackingMode,
            );
          },
        },
      ]);
      const observer = rt.msgSend(rt.msgSend(menuObserverClass, sel('alloc')), sel('init'));
      const center = rt.msgSend(rt.classes.get('NSNotificationCenter'), sel('defaultCenter'));
      msgSendPtr4(
        center,
        sel('addObserver:selector:name:object:'),
        observer,
        sel('menuBegan:'),
        nsString('NSMenuDidBeginTrackingNotification'),
        0n,
      );
      const win = app.createWindow({ width: 320, height: 240, title: 'context-menu', show: true });
      try {
        await loadPage(
          win,
          '<body style="height:100vh;margin:0"><script>addEventListener("contextmenu", (e) => { document.title = "contextmenu " + e.defaultPrevented; })</script></body>',
        );
        const window = nsWindowTitled('context-menu');
        const windowNumber = msgSendReturnsI64(window, sel('windowNumber'));
        for (const type of [3n, 4n]) {
          // NSEventTypeRightMouseDown, then NSEventTypeRightMouseUp, inside the page.
          const event = mouse.symbols.objc_msgSend(
            rt.classes.get('NSEvent'),
            sel(
              'mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:',
            ),
            type,
            100,
            100,
            0n,
            0,
            windowNumber,
            0n,
            0n,
            1n,
            1,
          );
          msgSendPtr(window, sel('sendEvent:'), event);
        }
        let title: unknown = '';
        for (let waited = 0; title === '' && waited < 3000; waited += 50) {
          await Bun.sleep(50);
          title = await win.webContents.executeJavaScript('document.title');
        }
        await Bun.sleep(300);
        expect(title).toBe('contextmenu false');
        expect(menus).toEqual([]);
      } finally {
        msgSendPtr(center, sel('removeObserver:'), observer);
        rt.msgSend(observer, sel('release'));
        win.destroy();
        app.quit();
        perform.close();
        mouse.close();
      }
    });

    test("a camera request asks the app's handler, and its answer is WebKit's decision", async () => {
      const send = dlopen(LIBOBJC_PATH, {
        objc_msgSend: { args: Array(7).fill(FFIType.u64), returns: FFIType.void },
      });
      const asked: NativePermissionRequest[] = [];
      const delegate = createUIDelegate({
        onClose: () => undefined,
        onWindowOpen: () => 0n,
        onPermissionRequest: (request, decide) => {
          asked.push(request);
          decide(false);
        },
      });
      try {
        const decision = new Promise<BlockArg>((resolve) => {
          const block = makeOneShotBlock((arg = null) => resolve(arg), [FFIType.i64]);
          const frame = frameInfo('https://example.com/call');
          send.symbols.objc_msgSend(
            delegate.handle,
            cocoa().selectors.get(MEDIA),
            0n,
            0n,
            frame,
            0n,
            block,
          );
        });
        // WKPermissionDecisionDeny.
        expect(Number(await withDeadline(decision, 2000))).toBe(2);
        expect(asked).toEqual([
          {
            permission: 'media',
            requestingUrl: 'https://example.com/call',
            isMainFrame: true,
            mediaTypes: ['video'],
          },
        ]);
      } finally {
        delegate.dispose();
        send.close();
      }
    });

    test("window.open hands the request and WebKit's configuration over, returning its view", () => {
      const seen: unknown[] = [];
      const delegate = createUIDelegate({
        onClose: () => undefined,
        onWindowOpen: (openRequest, configuration) => {
          seen.push(openRequest, configuration);
          return 0n;
        },
        onPermissionRequest: (_request, decide) => decide(undefined),
      });
      const configuration = nsString('a stand-in configuration');
      const created = msgSendPtr4(
        delegate.handle,
        cocoa().selectors.get(
          'webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:',
        ),
        0n,
        configuration,
        navigationAction('https://example.com/popup'),
        0n,
      );
      expect(created).toBe(0n);
      expect(seen).toEqual([
        { url: 'https://example.com/popup', features: '', disposition: 'foreground-tab' },
        configuration,
      ]);
      delegate.dispose();
    });
  });
}
