import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import {
  alertStyleForType,
  buildAlert,
  buildOpenPanel,
  buildSavePanel,
} from '../../../src/main/platform/macos/cocoa-dialog';
import { nsStringToString } from '../../../src/main/platform/macos/cocoa-foundation';
import {
  msgSendI64,
  msgSendReturnsI64,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import type { MessageBoxSpec } from '../../../src/main/platform/services';

const panelDirectory = (panel: bigint): string => {
  const rt = cocoa();
  const url = rt.msgSend(panel, rt.selectors.get('directoryURL'));
  return nsStringToString(rt.msgSend(url, rt.selectors.get('path')));
};

const panelName = (panel: bigint): string =>
  nsStringToString(cocoa().msgSend(panel, cocoa().selectors.get('nameFieldStringValue')));

const alertSpec = (buttons: string[], ids: Partial<MessageBoxSpec> = {}): MessageBoxSpec => ({
  message: 'Hi',
  detail: '',
  buttons,
  defaultId: -1,
  cancelId: 0,
  ...ids,
});

/** Each NSAlert button's key equivalent, in button order. */
const buttonKeys = (alert: bigint): string[] => {
  const rt = cocoa();
  const buttons = rt.msgSend(alert, rt.selectors.get('buttons'));
  const count = Number(msgSendReturnsI64(buttons, rt.selectors.get('count')));
  return Array.from({ length: count }, (_, i) =>
    nsStringToString(
      rt.msgSend(
        msgSendI64(buttons, rt.selectors.get('objectAtIndex:'), BigInt(i)),
        rt.selectors.get('keyEquivalent'),
      ),
    ),
  );
};

/**
 * Only the non-blocking *build* steps are tested. The *run* steps call
 * `runModal`, which spins a nested modal loop and cannot run on a headless CI
 * display, so they are exercised in real apps rather than here.
 */
if (currentPlatform() === 'macos') {
  describe('cocoa-dialog build steps', () => {
    test('buildAlert returns a non-null NSAlert', () => {
      const alert = buildAlert({ ...alertSpec(['OK', 'Cancel']), detail: 'There' });
      expect(alert).not.toBe(0n);
    });

    test('buildAlert tolerates an empty button list', () => {
      const alert = buildAlert(alertSpec([]));
      expect(alert).not.toBe(0n);
    });

    test('defaultId moves Return and cancelId binds Esc, so Return can be the safe button', () => {
      const alert = buildAlert(
        alertSpec(['Delete', 'Keep', 'Later'], { defaultId: 1, cancelId: 2 }),
      );
      expect(buttonKeys(alert)).toEqual(['', '\r', '\u001b']);
    });

    test('without a defaultId the first button keeps Return', () => {
      const alert = buildAlert(alertSpec(['Discard', 'Keep editing'], { cancelId: 1 }));
      expect(buttonKeys(alert)).toEqual(['\r', '\u001b']);
    });

    test('alertStyleForType maps Electron severities to NSAlertStyle', () => {
      expect(alertStyleForType('info')).toBe(1n);
      expect(alertStyleForType('question')).toBe(1n);
      expect(alertStyleForType('warning')).toBe(0n);
      expect(alertStyleForType('error')).toBe(2n);
      expect(alertStyleForType('none')).toBeUndefined();
      expect(alertStyleForType(undefined)).toBeUndefined();
    });

    test('buildAlert applies the alert style; AppKit reports it back', () => {
      const alert = buildAlert({ ...alertSpec(['OK']), message: 'Boom', type: 'error' });
      // NSAlertStyleCritical === 2.
      expect(msgSendReturnsI64(alert, cocoa().selectors.get('alertStyle'))).toBe(2n);
    });

    test('buildOpenPanel returns a non-null NSOpenPanel for files', () => {
      const panel = buildOpenPanel({
        canChooseFiles: true,
        canChooseDirectories: false,
        allowsMultipleSelection: false,
        canCreateDirectories: true,
        defaultPath: '',
        extensions: [],
      });
      expect(panel).not.toBe(0n);
    });

    test('buildOpenPanel configures a directory multi-select panel without crashing', () => {
      const panel = buildOpenPanel({
        canChooseFiles: false,
        canChooseDirectories: true,
        allowsMultipleSelection: true,
        canCreateDirectories: false,
        defaultPath: '/Volumes',
        extensions: [],
      });
      expect(panel).not.toBe(0n);
    });

    test('buildOpenPanel applies allowed file types without crashing', () => {
      const panel = buildOpenPanel({
        canChooseFiles: true,
        canChooseDirectories: false,
        allowsMultipleSelection: false,
        canCreateDirectories: false,
        defaultPath: '',
        extensions: ['png', 'jpg'],
      });
      expect(panel).not.toBe(0n);
    });

    test('buildSavePanel returns a non-null NSSavePanel', () => {
      expect(buildSavePanel({ defaultName: 'untitled.txt', extensions: [] })).not.toBe(0n);
    });

    test('buildSavePanel splits an absolute defaultPath into directory and name, as Electron', () => {
      const panel = buildSavePanel({ defaultName: '/Library/report.pdf', extensions: [] });
      expect(panelDirectory(panel)).toBe('/Library');
      expect(panelName(panel)).toBe('report.pdf');
    });

    test('buildSavePanel opens at a defaultPath that is an existing directory', () => {
      const panel = buildSavePanel({ defaultName: '/Library', extensions: [] });
      expect(panelDirectory(panel)).toBe('/Library');
      expect(panelName(panel)).not.toBe('Library');
    });

    test('buildSavePanel tolerates an empty default name', () => {
      expect(buildSavePanel({ defaultName: '', extensions: ['md'] })).not.toBe(0n);
    });
  });
}
