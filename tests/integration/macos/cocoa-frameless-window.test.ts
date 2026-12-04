import { dlopen, FFIType, JSCallback } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { cstr } from '../../../src/main/platform/cstr';
import { framelessWindowClass } from '../../../src/main/platform/macos/cocoa-frameless-window';
import {
  msgSendPtrI64,
  msgSendReturnsI64,
  msgSendReturnsU8,
  msgSendU8,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { LIBOBJC_PATH } from '../../../src/main/platform/macos/objc';
import { createNativeApplication } from '../../../src/main/platform/index';
import { loadPage, nsWindowTitled } from '../../helpers/macos-window';

/** A 320x240 page: a 60 px drag bar, a no-drag button at its right end, then plain content. */
const TITLE_BAR_PAGE = `<body style="margin:0">
  <div style="--app-region: drag; height: 60px; position: relative">
    title
    <button style="--app-region: no-drag; position: absolute; right: 0; width: 80px; height: 60px">x</button>
  </div>
  <div style="height: 180px">content</div>
</body>`;

const NS_LEFT_MOUSE_DOWN = 1n;
const NS_LEFT_MOUSE_UP = 2n;

describe.skipIf(currentPlatform() !== 'macos')('a frameless window', () => {
  // Needs our app in the foreground: on a desktop someone is using, macOS may hand focus
  // back to their app mid-test. CI's runner has no user, so it runs there.
  test.skipIf(process.env['CI'] !== 'true')(
    'a press on its --app-region: drag bar starts a window drag, a no-drag child does not',
    async () => {
      const rt = cocoa();
      const sel = (name: string): bigint => rt.selectors.get(name);
      const objc = dlopen(LIBOBJC_PATH, {
        class_replaceMethod: {
          args: [FFIType.u64, FFIType.u64, FFIType.u64, FFIType.cstring],
          returns: FFIType.u64,
        },
        class_getMethodImplementation: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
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
      // Records the drags instead of handing a synthetic press to the window server.
      const drags: bigint[] = [];
      const spy = new JSCallback(
        (_self: bigint, _cmd: bigint, event: bigint) => {
          drags.push(msgSendReturnsI64(BigInt(event), sel('type')));
        },
        { args: [FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.void },
      );
      const windowClass = framelessWindowClass();
      const drag = sel('performWindowDragWithEvent:');
      const inherited = objc.symbols.class_getMethodImplementation(
        rt.classes.get('NSWindow'),
        drag,
      );
      objc.symbols.class_replaceMethod(windowClass, drag, BigInt(spy.ptr ?? 0), cstr('v@:@'));
      // The pinned engine's backend (Blink with a cef pin), whose frameless windows share the class.
      const app = createNativeApplication();
      app.start();
      try {
        const win = app.createWindow({
          width: 320,
          height: 240,
          title: 'frameless-drag',
          show: true,
          frame: false,
        });
        await loadPage(win, TITLE_BAR_PAGE);
        const window = nsWindowTitled('frameless-drag');
        const nsApp = rt.msgSend(rt.classes.get('NSApplication'), sel('sharedApplication'));
        // A CI runner's app is not active by default: a posted press reaches only the key window.
        msgSendU8(nsApp, sel('activateIgnoringOtherApps:'), 1);
        rt.msgSend(window, sel('makeKeyAndOrderFront:'));
        // A posted press reaches only the key window, and a runner can take a moment to grant it.
        for (let waited = 0; waited < 5000; waited += 50) {
          if (msgSendReturnsU8(window, sel('isKeyWindow')) !== 0) {
            break;
          }
          await Bun.sleep(50);
        }
        expect(msgSendReturnsU8(window, sel('isKeyWindow'))).toBe(1);
        const windowNumber = msgSendReturnsI64(window, sel('windowNumber'));
        /** Presses at (x, y) from the window's top-left; the drag decision is the page's, so wait. */
        const press = async (x: number, y: number, expectDrag = false): Promise<bigint[]> => {
          drags.length = 0;
          for (const type of [NS_LEFT_MOUSE_DOWN, NS_LEFT_MOUSE_UP]) {
            const event = mouse.symbols.objc_msgSend(
              rt.classes.get('NSEvent'),
              sel(
                'mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:',
              ),
              type,
              x,
              240 - y,
              0n,
              0,
              windowNumber,
              0n,
              0n,
              1n,
              1,
            );
            // Posted, not sent, so it becomes NSApp's currentEvent as a real press does.
            msgSendPtrI64(nsApp, sel('postEvent:atStart:'), event, 0n);
            // A drag is awaited up to 3 s (CI is slow); its absence needs a fixed wait.
            for (let waited = 0; waited < (expectDrag ? 3000 : 300); waited += 50) {
              await Bun.sleep(50);
              if (expectDrag && drags.length > 0) {
                break;
              }
            }
          }
          return [...drags];
        };
        // The first press can land before the page's handler is wired; it gets three tries.
        let first: bigint[] = [];
        for (let attempt = 0; attempt < 3 && first.length === 0; attempt += 1) {
          first = await press(20, 30, true);
        }
        expect(first).toEqual([NS_LEFT_MOUSE_DOWN]);
        expect(await press(300, 30)).toEqual([]);
        expect(await press(20, 150)).toEqual([]);
        win.destroy();
      } finally {
        objc.symbols.class_replaceMethod(windowClass, drag, inherited, cstr('v@:@'));
        app.quit();
        objc.close();
        mouse.close();
        setTimeout(() => spy.close(), 0);
      }
    },
  );
});
