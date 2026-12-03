import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { createMacOSApplication } from '../../../src/main/platform/macos/cocoa-backend';
import { dlopen, FFIType } from 'bun:ffi';
import { nsString } from '../../../src/main/platform/macos/cocoa-foundation';
import {
  msgSendPtr,
  msgSendPtr3,
  msgSendPtr4,
  msgSendPtrPtr,
  msgSendReturnsI64,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { defineObjcClass } from '../../../src/main/platform/macos/cocoa-runtime-class';
import { readBoxed } from '../../../src/main/platform/macos/cocoa-screen';
import { contentSize } from '../../../src/main/platform/macos/cocoa-window-geometry';
import { LIBOBJC_PATH } from '../../../src/main/platform/macos/objc';
import { nsWindowTitled, waitFor } from '../../helpers/macos-window';

const sel = (name: string): bigint => cocoa().selectors.get(name);

let observerClass: bigint | undefined;

describe.skipIf(currentPlatform() !== 'macos')('MacOSWindow', () => {
  // Needs our app in the foreground: on a desktop someone is using, macOS may hand focus
  // back to their app mid-test. CI's runner has no user, so it runs there.
  test.skipIf(process.env['CI'] !== 'true')(
    'a sheet takes key status without a blur, as in Electron',
    async () => {
      const app = createMacOSApplication();
      app.start();
      try {
        const win = app.createWindow({
          width: 320,
          height: 240,
          title: 'sheet-focus',
          show: false,
        });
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
    },
  );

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

  test("popupMenu puts the menu's top-left at the point, measured from the content's top", () => {
    const rt = cocoa();
    const app = createMacOSApplication();
    app.start();
    const objc = dlopen(LIBOBJC_PATH, {
      // performSelector:withObject:afterDelay:inModes:
      objc_msgSend: {
        args: [FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.f64, FFIType.u64],
        returns: FFIType.void,
      },
    });
    const pointLookup = dlopen(LIBOBJC_PATH, {
      // +[NSWindow windowNumberAtPoint:belowWindowWithWindowNumber:]
      objc_msgSend: {
        args: [FFIType.u64, FFIType.u64, FFIType.f64, FFIType.f64, FFIType.i64],
        returns: FFIType.i64,
      },
    });
    const trackingMode = msgSendPtr(
      rt.classes.get('NSArray'),
      sel('arrayWithObject:'),
      nsString('NSEventTrackingRunLoopMode'),
    );
    rt.msgSend(trackingMode, sel('retain'));
    const win = app.createWindow({ width: 320, height: 240, title: 'popup-at', show: true });
    const window = nsWindowTitled('popup-at');
    // AppKit's y grows upward: the content's top is the frame's bottom plus the content height.
    const [frameLeft = 0, frameBottom = 0] = readBoxed(window, 'frame', 4);
    const contentTop = frameBottom + contentSize(window).height;
    const windowNumber = msgSendReturnsI64(window, sel('windowNumber'));
    /** Whether a window other than ours (the menu) is frontmost just inside the point. */
    const covered: boolean[] = [];
    observerClass ??= defineObjcClass('BunmaskaTestPopupObserver', 'NSObject', [
      {
        selector: 'menuBegan:',
        typeEncoding: 'v@:@',
        args: ['object'],
        impl: (self, _cmd, note) => {
          // Checked once the menu is on screen, then ended: popupMenu blocks in its loop.
          objc.symbols.objc_msgSend(
            self,
            sel('performSelector:withObject:afterDelay:inModes:'),
            sel('checkMenu:'),
            rt.msgSend(note, sel('object')),
            0.2,
            trackingMode,
          );
        },
      },
      {
        selector: 'checkMenu:',
        typeEncoding: 'v@:@',
        args: ['object'],
        impl: (_self, _cmd, menu) => {
          const front = pointLookup.symbols.objc_msgSend(
            rt.classes.get('NSWindow'),
            sel('windowNumberAtPoint:belowWindowWithWindowNumber:'),
            frameLeft + 10 + 6,
            contentTop - 20 - 6,
            0n,
          );
          covered.push(BigInt(front) !== windowNumber);
          rt.msgSend(menu, sel('cancelTracking'));
        },
      },
    ]);
    const observer = rt.msgSend(rt.msgSend(observerClass, sel('alloc')), sel('init'));
    const center = rt.msgSend(rt.classes.get('NSNotificationCenter'), sel('defaultCenter'));
    msgSendPtr4(
      center,
      sel('addObserver:selector:name:object:'),
      observer,
      sel('menuBegan:'),
      nsString('NSMenuDidBeginTrackingNotification'),
      0n,
    );
    const menu = rt.msgSend(rt.msgSend(rt.classes.get('NSMenu'), sel('alloc')), sel('init'));
    for (const title of ['One', 'Two', 'Three']) {
      msgSendPtr3(
        menu,
        sel('addItemWithTitle:action:keyEquivalent:'),
        nsString(title),
        0n,
        nsString(''),
      );
    }
    try {
      win.popupMenu(menu, 10, 20);
      expect(covered).toEqual([true]);
    } finally {
      msgSendPtr(center, sel('removeObserver:'), observer);
      rt.msgSend(observer, sel('release'));
      win.destroy();
      app.quit();
      objc.close();
      pointLookup.close();
    }
  });
});
