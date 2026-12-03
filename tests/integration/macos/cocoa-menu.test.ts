import { beforeAll, describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import {
  clickRegistrySize,
  disposeMenu,
  handOverRoleMenus,
  menuItemCount,
  performMenuItem,
  realizeMenu,
  setApplicationMenu,
} from '../../../src/main/platform/macos/cocoa-menu';
import {
  msgSendI64,
  msgSendPtr,
  msgSendReturnsI64,
  msgSendReturnsU8,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import type { Handle } from '../../../src/main/platform/macos/objc';
import { objcWeakRef } from '../../helpers/objc-weak';
import type { NativeMenuItemSpec } from '../../../src/main/platform/services';

/** Realize one item and run AppKit's autoenable pass, as opening the menu or a key press does. */
const realizeAndValidate = (spec: NativeMenuItemSpec): { menu: Handle; item: Handle } => {
  const rt = cocoa();
  const menu = realizeMenu([spec]);
  rt.msgSend(menu, rt.selectors.get('update'));
  return { menu, item: msgSendI64(menu, rt.selectors.get('itemAtIndex:'), 0n) };
};

const appSubmenu = (): NativeMenuItemSpec => ({
  label: 'App',
  type: 'submenu',
  enabled: true,
  submenu: [{ label: 'About', type: 'normal', enabled: true, onClick: () => undefined }],
});

/** Bun.sleep(0) resolves before a pending setTimeout(0); this waits for it. */
const nextTick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const isEnabled = (item: Handle): boolean =>
  msgSendReturnsU8(item, cocoa().selectors.get('isEnabled')) === 1;

const itemStates = (menu: Handle): bigint[] => {
  const rt = cocoa();
  return Array.from({ length: menuItemCount(menu) }, (_, i) =>
    msgSendReturnsI64(
      msgSendI64(menu, rt.selectors.get('itemAtIndex:'), BigInt(i)),
      rt.selectors.get('state'),
    ),
  );
};

if (currentPlatform() === 'macos') {
  describe('cocoa-menu', () => {
    // performActionForItemAtIndex: dispatches through NSApp; without it nothing fires.
    beforeAll(() => {
      const rt = cocoa();
      rt.msgSend(rt.classes.get('NSApplication'), rt.selectors.get('sharedApplication'));
    });

    test('realizeMenu builds a menu whose item count matches the spec', () => {
      const menu = realizeMenu([
        { label: 'One', type: 'normal', enabled: true },
        { label: '', type: 'separator', enabled: true },
        { label: 'Two', type: 'normal', enabled: true },
      ]);
      expect(menuItemCount(menu)).toBe(3);
    });

    test('a role item wires the first-responder selector with a nil target', () => {
      const rt = cocoa();
      const menu = realizeMenu([
        {
          label: 'Copy',
          type: 'normal',
          enabled: true,
          accelerator: 'CommandOrControl+C',
          role: 'copy',
        },
      ]);
      const item = msgSendI64(menu, rt.selectors.get('itemAtIndex:'), 0n);
      // action == @selector(copy:); target == nil (0n) so AppKit uses the responder chain.
      expect(rt.msgSend(item, rt.selectors.get('action'))).toBe(rt.selectors.get('copy:'));
      expect(rt.msgSend(item, rt.selectors.get('target'))).toBe(0n);
    });

    test('a role with a click still takes the native selector, never the click', () => {
      const rt = cocoa();
      const menu = realizeMenu([
        { label: 'Paste', type: 'normal', enabled: true, role: 'paste', onClick: () => undefined },
      ]);
      const item = msgSendI64(menu, rt.selectors.get('itemAtIndex:'), 0n);
      expect(rt.msgSend(item, rt.selectors.get('action'))).toBe(rt.selectors.get('paste:'));
      expect(rt.msgSend(item, rt.selectors.get('target'))).toBe(0n);
    });

    test('a role Electron runs in JS on macOS (reload) fires its onClick', () => {
      let reloads = 0;
      const menu = realizeMenu([
        {
          label: 'Reload',
          type: 'normal',
          enabled: true,
          role: 'reload',
          accelerator: 'CmdOrCtrl+R',
          onClick: () => {
            reloads += 1;
          },
        },
      ]);
      performMenuItem(menu, 0);
      expect(reloads).toBe(1);
    });

    test('a Window role submenu becomes NSApp windowsMenu, so it lists the open windows', () => {
      const rt = cocoa();
      const menu = realizeMenu([
        {
          label: 'Window',
          type: 'submenu',
          enabled: true,
          role: 'windowMenu',
          submenu: [{ label: 'Minimize', type: 'normal', enabled: true, role: 'minimize' }],
        },
      ]);
      const submenu = rt.msgSend(
        msgSendI64(menu, rt.selectors.get('itemAtIndex:'), 0n),
        rt.selectors.get('submenu'),
      );
      const app = rt.msgSend(
        rt.classes.get('NSApplication'),
        rt.selectors.get('sharedApplication'),
      );
      // As a real app: the Window menu is part of the main menu. Earlier files in this process leave
      // their own main menu behind, so set this one and put theirs back after.
      const previous = rt.msgSend(app, rt.selectors.get('mainMenu'));
      msgSendPtr(app, rt.selectors.get('setMainMenu:'), menu);
      handOverRoleMenus(menu);
      try {
        expect(rt.msgSend(app, rt.selectors.get('windowsMenu'))).toBe(submenu);
      } finally {
        msgSendPtr(app, rt.selectors.get('setMainMenu:'), previous);
      }
    });

    test("a hidden item stays in the menu with its shortcut working (Electron's alias idiom)", () => {
      const rt = cocoa();
      const menu = realizeMenu([
        {
          label: 'Zoom In',
          type: 'normal',
          enabled: true,
          visible: false,
          accelerator: 'CmdOrCtrl+=',
          onClick: () => undefined,
        },
      ]);
      const item = msgSendI64(menu, rt.selectors.get('itemAtIndex:'), 0n);
      expect(msgSendReturnsU8(item, rt.selectors.get('isHidden'))).toBe(1);
      expect(msgSendReturnsU8(item, rt.selectors.get('allowsKeyEquivalentWhenHidden'))).toBe(1);
    });

    test('performMenuItem fires the clicked item JS callback with the right item', () => {
      const fired: string[] = [];
      const menu = realizeMenu([
        {
          label: 'Alpha',
          type: 'normal',
          enabled: true,
          onClick: () => fired.push('alpha'),
        },
        {
          label: 'Beta',
          type: 'normal',
          enabled: true,
          onClick: () => fired.push('beta'),
        },
      ]);
      performMenuItem(menu, 1);
      performMenuItem(menu, 0);
      expect(fired).toEqual(['beta', 'alpha']);
    });

    test('a disabled item stays disabled through autoenable and does not fire', () => {
      let fired = false;
      const { menu, item } = realizeAndValidate({
        label: 'Save',
        type: 'normal',
        enabled: false,
        accelerator: 'Command+S',
        onClick: () => {
          fired = true;
        },
      });
      expect(isEnabled(item)).toBe(false);
      performMenuItem(menu, 0);
      expect(fired).toBe(false);
    });

    test('a role item with enabled:false stays disabled through autoenable', () => {
      const { item } = realizeAndValidate({
        label: 'Quit',
        type: 'normal',
        enabled: false,
        accelerator: 'CommandOrControl+Q',
        role: 'quit',
      });
      expect(isEnabled(item)).toBe(false);
    });

    test('an enabled item without a click handler renders enabled', () => {
      const { item } = realizeAndValidate({
        label: 'Info',
        type: 'normal',
        enabled: true,
      });
      expect(isEnabled(item)).toBe(true);
    });

    test('a bare-key accelerator carries no Command modifier', () => {
      const { item } = realizeAndValidate({
        label: 'Search',
        type: 'normal',
        enabled: true,
        accelerator: '/',
      });
      expect(msgSendReturnsI64(item, cocoa().selectors.get('keyEquivalentModifierMask'))).toBe(0n);
    });

    test('clicking a checkbox toggles its check mark', () => {
      const menu = realizeMenu([
        { label: 'Wrap', type: 'checkbox', enabled: true, checked: false },
      ]);
      performMenuItem(menu, 0);
      expect(itemStates(menu)).toEqual([1n]);
      performMenuItem(menu, 0);
      expect(itemStates(menu)).toEqual([0n]);
    });

    test('clicking a radio checks it and clears only its adjacent radio group', () => {
      const radio = (checked: boolean): NativeMenuItemSpec => ({
        label: 'R',
        type: 'radio',
        enabled: true,
        checked,
      });
      const separator: NativeMenuItemSpec = {
        label: '',
        type: 'separator',
        enabled: true,
      };
      const menu = realizeMenu([radio(false), radio(true), separator, radio(true)]);
      performMenuItem(menu, 0);
      expect(itemStates(menu)).toEqual([1n, 0n, 0n, 1n]);
    });

    test('a radio group runs past a normal item to the separator, as the JS model does', () => {
      const menu = realizeMenu([
        { label: 'Grid', type: 'radio', enabled: true, checked: true },
        { label: 'Reset view', type: 'normal', enabled: true, onClick: () => undefined },
        { label: 'List', type: 'radio', enabled: true, checked: false },
      ]);
      performMenuItem(menu, 2);
      expect(itemStates(menu)).toEqual([0n, 0n, 1n]);
    });

    test('a submenu is realized with its own items', () => {
      const rt = cocoa();
      const menu = realizeMenu([
        {
          label: 'File',
          type: 'submenu',
          enabled: true,
          submenu: [
            { label: 'New', type: 'normal', enabled: true, accelerator: 'CmdOrCtrl+N' },
            { label: 'Open', type: 'normal', enabled: true, accelerator: 'CmdOrCtrl+O' },
          ],
        },
      ]);
      expect(menuItemCount(menu)).toBe(1);
      const fileItem = msgSendI64(menu, rt.selectors.get('itemAtIndex:'), 0n);
      const submenu = rt.msgSend(fileItem, rt.selectors.get('submenu'));
      expect(menuItemCount(submenu)).toBe(2);
    });

    test('setApplicationMenu installs the menu as the main menu', () => {
      const rt = cocoa();
      const menu = realizeMenu([appSubmenu()]);
      setApplicationMenu(menu);
      const app = rt.msgSend(
        rt.classes.get('NSApplication'),
        rt.selectors.get('sharedApplication'),
      );
      expect(rt.msgSend(app, rt.selectors.get('mainMenu'))).toBe(menu);
    });

    test('disposeMenu frees the whole tree and forgets its handlers', async () => {
      const rt = cocoa();
      await nextTick();
      const registered = clickRegistrySize();
      const menu = realizeMenu([appSubmenu()]);
      const submenu = rt.msgSend(
        msgSendI64(menu, rt.selectors.get('itemAtIndex:'), 0n),
        rt.selectors.get('submenu'),
      );
      const menuRef = objcWeakRef(menu);
      const itemRef = objcWeakRef(msgSendI64(submenu, rt.selectors.get('itemAtIndex:'), 0n));

      disposeMenu(menu);
      await nextTick();

      expect(menuRef()).toBe(0n);
      expect(itemRef()).toBe(0n);
      expect(clickRegistrySize()).toBe(registered);
    });

    // AppKit may hold the outgoing main menu past a tick, so this checks our side only.
    test('replacing the application menu disposes the old one', async () => {
      setApplicationMenu(realizeMenu([appSubmenu()]));
      await nextTick();
      const registered = clickRegistrySize();

      setApplicationMenu(realizeMenu([appSubmenu()]));
      await nextTick();

      expect(clickRegistrySize()).toBe(registered);
    });
  });
}
