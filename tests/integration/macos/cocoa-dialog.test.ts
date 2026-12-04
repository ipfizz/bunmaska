import { dlopen, FFIType } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { createMacOSApplication } from '../../../src/main/platform/macos/cocoa-backend';
import {
  buildAlert,
  buildOpenPanel,
  buildSavePanel,
  isCheckboxChecked,
} from '../../../src/main/platform/macos/cocoa-dialog';
import {
  showMessageBox,
  showMessageBoxSync,
  showOpenDialog,
} from '../../../src/main/platform/macos/cocoa-dialog-run';
import { nsString, nsStringToString } from '../../../src/main/platform/macos/cocoa-foundation';
import {
  msgSendI64,
  msgSendInitWithContentRect,
  msgSendPtr,
  msgSendPtrI64,
  msgSendPtrReturnsU8,
  msgSendReturnsI64,
  msgSendReturnsU8,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { defineObjcClass } from '../../../src/main/platform/macos/cocoa-runtime-class';
import { type Handle, LIBOBJC_PATH } from '../../../src/main/platform/macos/objc';
import type {
  MessageBoxSpec,
  OpenDialogSpec,
  SaveDialogSpec,
} from '../../../src/main/platform/services';

const sel = (name: string): Handle => cocoa().selectors.get(name);
const text = (object: Handle, getter: string): string =>
  nsStringToString(cocoa().msgSend(object, sel(getter)));
const flag = (object: Handle, getter: string): boolean =>
  msgSendReturnsU8(object, sel(getter)) === 1;

const alertSpec = (buttons: string[], more: Partial<MessageBoxSpec> = {}): MessageBoxSpec => ({
  message: 'Hi',
  detail: '',
  buttons,
  defaultId: -1,
  cancelId: 0,
  ...more,
});

const openSpec = (more: Partial<OpenDialogSpec> = {}): OpenDialogSpec => ({
  canChooseFiles: true,
  canChooseDirectories: false,
  allowsMultipleSelection: false,
  canCreateDirectories: false,
  defaultPath: '',
  extensions: [],
  ...more,
});

const saveSpec = (more: Partial<SaveDialogSpec> = {}): SaveDialogSpec => ({
  defaultName: '',
  extensions: [],
  ...more,
});

/** Each NSAlert button's key equivalent, in button order. */
const buttonKeys = (alert: Handle): string[] => {
  const buttons = cocoa().msgSend(alert, sel('buttons'));
  const count = Number(msgSendReturnsI64(buttons, sel('count')));
  return Array.from({ length: count }, (_, i) =>
    text(msgSendI64(buttons, sel('objectAtIndex:'), BigInt(i)), 'keyEquivalent'),
  );
};

const strings = (array: Handle): string[] =>
  Array.from({ length: Number(msgSendReturnsI64(array, sel('count'))) }, (_, i) =>
    nsStringToString(msgSendI64(array, sel('objectAtIndex:'), BigInt(i))),
  );

const withDeadline = <T>(promise: Promise<T>, ms: number): Promise<T | 'timeout'> =>
  Promise.race([promise, Bun.sleep(ms).then(() => 'timeout' as const)]);

/** A visible window that can hold a sheet, closed by the returned function. */
const visibleWindow = (): { window: Handle; close: () => void } => {
  const app = createMacOSApplication();
  app.start();
  const window = msgSendInitWithContentRect(
    cocoa().msgSend(cocoa().classes.get('NSWindow'), sel('alloc')),
    sel('initWithContentRect:styleMask:backing:defer:'),
    [100, 100, 400, 300],
    1n,
    2n,
    false,
  );
  msgSendPtr(window, sel('makeKeyAndOrderFront:'), 0n);
  return {
    window,
    close: () => {
      cocoa().msgSend(window, sel('close'));
      app.quit();
    },
  };
};

const endAttachedSheet = (window: Handle, response: bigint): void => {
  const sheet = cocoa().msgSend(window, sel('attachedSheet'));
  expect(sheet).not.toBe(0n);
  msgSendPtrI64(window, sel('endSheet:returnCode:'), sheet, response);
};

describe.skipIf(currentPlatform() !== 'macos')('cocoa-dialog builders', () => {
  test('defaultId moves Return and cancelId binds Esc, so Return can be the safe button', () => {
    const alert = buildAlert(alertSpec(['Delete', 'Keep', 'Later'], { defaultId: 1, cancelId: 2 }));
    expect(buttonKeys(alert)).toEqual(['', '\r', '\u001b']);
  });

  test('without a defaultId the first button keeps Return, and no buttons means one OK', () => {
    expect(buttonKeys(buildAlert(alertSpec(['Discard', 'Keep'], { cancelId: 1 })))).toEqual([
      '\r',
      '\u001b',
    ]);
    expect(buttonKeys(buildAlert(alertSpec([])))).toEqual(['\r']);
  });

  test("a warning gets the critical style, as Electron's does", () => {
    const style = (type: NonNullable<MessageBoxSpec['type']>): bigint =>
      msgSendReturnsI64(buildAlert(alertSpec(['OK'], { type })), sel('alertStyle'));
    expect([style('warning'), style('error'), style('info')]).toEqual([2n, 2n, 1n]);
  });

  test('a checkbox label shows a checkbox whose state is read back', () => {
    const alert = buildAlert(
      alertSpec(['OK'], { checkboxLabel: 'Remember', checkboxChecked: true }),
    );
    expect(text(cocoa().msgSend(alert, sel('suppressionButton')), 'title')).toBe('Remember');
    expect(isCheckboxChecked(alert)).toBe(true);
    msgSendI64(cocoa().msgSend(alert, sel('suppressionButton')), sel('setState:'), 0n);
    expect(isCheckboxChecked(alert)).toBe(false);
    expect(isCheckboxChecked(buildAlert(alertSpec(['OK'])))).toBe(false);
  });

  test('a textWidth gives the alert an accessory view', () => {
    const alert = buildAlert(alertSpec(['OK'], { textWidth: 400 }));
    expect(cocoa().msgSend(alert, sel('accessoryView'))).not.toBe(0n);
  });

  test("an open panel takes Electron's labels and properties", () => {
    const panel = buildOpenPanel(
      openSpec({
        title: 'Import',
        buttonLabel: 'Import',
        message: 'Pick one',
        showHiddenFiles: true,
        treatPackageAsDirectory: true,
        noResolveAliases: true,
      }),
    );
    expect([text(panel, 'title'), text(panel, 'prompt'), text(panel, 'message')]).toEqual([
      'Import',
      'Import',
      'Pick one',
    ]);
    expect(flag(panel, 'showsHiddenFiles')).toBe(true);
    expect(flag(panel, 'treatsFilePackagesAsDirectories')).toBe(true);
    expect(flag(panel, 'resolvesAliases')).toBe(false);
  });

  test("a multi-part extension allows its last part, as Electron's 'tar.gz' does", () => {
    const panel = buildOpenPanel(openSpec({ extensions: ['tar.gz', 'gz', 'zip'] }));
    expect(strings(cocoa().msgSend(panel, sel('allowedFileTypes')))).toEqual(['gz', 'zip']);
  });

  test('a save panel takes the name field label and can hide the tags field', () => {
    const panel = buildSavePanel(saveSpec({ nameFieldLabel: 'Export as:', showsTagField: false }));
    expect(text(panel, 'nameFieldLabel')).toBe('Export as:');
    expect(flag(panel, 'showsTagField')).toBe(false);
    expect(flag(buildSavePanel(saveSpec()), 'showsTagField')).toBe(true);
  });

  test('buildSavePanel splits an absolute defaultPath into directory and name, as Electron', () => {
    const panel = buildSavePanel(saveSpec({ defaultName: '/Library/report.pdf' }));
    expect(text(cocoa().msgSend(panel, sel('directoryURL')), 'path')).toBe('/Library');
    expect(text(panel, 'nameFieldStringValue')).toBe('report.pdf');
  });

  test('buildSavePanel opens at a defaultPath that is an existing directory', () => {
    const panel = buildSavePanel(saveSpec({ defaultName: '/Library' }));
    expect(text(cocoa().msgSend(panel, sel('directoryURL')), 'path')).toBe('/Library');
    expect(text(panel, 'nameFieldStringValue')).not.toBe('Library');
  });
});

describe.skipIf(currentPlatform() !== 'macos')('cocoa-dialog on a parent window', () => {
  test('a message box is a sheet on the window and answers with the button and checkbox', async () => {
    const { window, close } = visibleWindow();
    try {
      const answer = showMessageBox(
        alertSpec(['OK', 'Cancel'], {
          checkboxLabel: 'Remember',
          checkboxChecked: true,
          parentWindow: window,
        }),
      );
      endAttachedSheet(window, 1001n);
      expect(await withDeadline(answer, 5000)).toEqual({ response: 1, checkboxChecked: true });
    } finally {
      close();
    }
  });

  test('an aborted signal ends the sheet, answering with cancelId', async () => {
    const { window, close } = visibleWindow();
    try {
      const controller = new AbortController();
      const answer = showMessageBox(
        alertSpec(['Save', "Don't Save", 'Cancel'], {
          cancelId: 2,
          parentWindow: window,
          signal: controller.signal,
        }),
      );
      expect(cocoa().msgSend(window, sel('attachedSheet'))).not.toBe(0n);
      controller.abort();
      expect(await withDeadline(answer, 5000)).toEqual({ response: 2, checkboxChecked: false });
    } finally {
      close();
    }
  });

  test('an open panel is a sheet on the window, and a cancel answers no paths', async () => {
    const { window, close } = visibleWindow();
    try {
      const answer = showOpenDialog(openSpec({ parentWindow: window }));
      endAttachedSheet(window, 0n);
      expect(await withDeadline(answer, 5000)).toEqual([]);
    } finally {
      close();
    }
  });

  test("without a window an open panel is modeless, as Electron's: nothing waits on it", async () => {
    const app = createMacOSApplication();
    app.start();
    try {
      const answer = showOpenDialog(openSpec());
      const windows = cocoa().msgSend(
        cocoa().msgSend(cocoa().classes.get('NSApplication'), sel('sharedApplication')),
        sel('windows'),
      );
      const panel = Array.from(
        { length: Number(msgSendReturnsI64(windows, sel('count'))) },
        (_, i) => msgSendI64(windows, sel('objectAtIndex:'), BigInt(i)),
      ).find(
        (window) =>
          msgSendPtrReturnsU8(window, sel('isKindOfClass:'), cocoa().classes.get('NSOpenPanel')) ===
            1 && flag(window, 'isVisible'),
      );
      expect(panel).toBeDefined();
      msgSendPtr(panel ?? 0n, sel('cancel:'), 0n);
      expect(await withDeadline(answer, 5000)).toEqual([]);
    } finally {
      app.quit();
    }
  });

  test('the Sync form blocks on the sheet until it ends', () => {
    const { window, close } = visibleWindow();
    // Stands in for the user's click: AppKit calls it inside the modal session.
    const clicker = cocoa().msgSend(
      cocoa().msgSend(
        defineObjcClass('BunmaskaTestSheetClicker', 'NSObject', [
          {
            selector: 'clickSecondButton:',
            typeEncoding: 'v@:@',
            args: ['object'],
            impl: (_self, _cmd, target) => endAttachedSheet(target, 1001n),
          },
        ]),
        sel('alloc'),
      ),
      sel('init'),
    );
    const objc = dlopen(LIBOBJC_PATH, {
      objc_msgSend: {
        args: [FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.f64, FFIType.u64],
        returns: FFIType.void,
      },
    });
    try {
      const modes = msgSendPtr(
        cocoa().classes.get('NSArray'),
        sel('arrayWithObject:'),
        nsString('NSModalPanelRunLoopMode'),
      );
      objc.symbols.objc_msgSend(
        clicker,
        sel('performSelector:withObject:afterDelay:inModes:'),
        sel('clickSecondButton:'),
        window,
        0.3,
        modes,
      );
      expect(showMessageBoxSync(alertSpec(['OK', 'Cancel'], { parentWindow: window }))).toBe(1);
    } finally {
      objc.close();
      close();
    }
  });
});
