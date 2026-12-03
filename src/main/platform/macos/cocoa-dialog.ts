import { statSync } from 'node:fs';
import { basename, dirname, isAbsolute } from 'node:path';
import { nsString } from './cocoa-foundation';
import { msgSendI64, msgSendPtr, msgSendU8 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import type { MessageBoxSpec, MessageBoxType, OpenDialogSpec, SaveDialogSpec } from '../services';
import type { Handle } from './objc';

// The build* steps are apart from the runners, which block in modal loops CI cannot dismiss.

/** The `NSAlertStyle` Electron gives a message-box `type`; `undefined` keeps NSAlert's own. */
export const alertStyleForType = (type: MessageBoxType | undefined): bigint | undefined => {
  switch (type) {
    case 'info':
      return 1n; // NSAlertStyleInformational
    case 'warning':
    case 'error':
      return 2n; // NSAlertStyleCritical: AppKit has no error icon, so Electron shows both so.
    default:
      return undefined;
  }
};

/** macOS matches one extension per type, so `tar.gz` allows `gz`, as Electron passes it. */
export const allowedFileTypes = (extensions: ReadonlyArray<string>): string[] => [
  ...new Set(extensions.map((extension) => extension.slice(extension.lastIndexOf('.') + 1))),
];

/** `[NSArray]` of `NSString`s built incrementally (no varargs) from JS strings. */
const nsArrayOfStrings = (strings: ReadonlyArray<string>): Handle => {
  const rt = cocoa();
  const array = rt.msgSend(rt.classes.get('NSMutableArray'), rt.selectors.get('array'));
  for (const s of strings) {
    msgSendPtr(array, rt.selectors.get('addObject:'), nsString(s));
  }
  return array;
};

const setDirectory = (panel: Handle, path: string): void => {
  const rt = cocoa();
  const url = msgSendPtr(
    rt.classes.get('NSURL'),
    rt.selectors.get('fileURLWithPath:'),
    nsString(path),
  );
  msgSendPtr(panel, rt.selectors.get('setDirectoryURL:'), url);
};

/** Build (but do not run) an `NSAlert` for a message box. Returns its handle, +1. */
export const buildAlert = (spec: MessageBoxSpec): Handle => {
  const rt = cocoa();
  const alert = rt.msgSend(
    rt.msgSend(rt.classes.get('NSAlert'), rt.selectors.get('alloc')),
    rt.selectors.get('init'),
  );
  msgSendPtr(alert, rt.selectors.get('setMessageText:'), nsString(spec.message));
  msgSendPtr(alert, rt.selectors.get('setInformativeText:'), nsString(spec.detail));
  const style = alertStyleForType(spec.type);
  if (style !== undefined) {
    msgSendI64(alert, rt.selectors.get('setAlertStyle:'), style);
  }
  const buttons = spec.buttons.length > 0 ? spec.buttons : ['OK'];
  for (const title of buttons) {
    // An empty title crashes AppKit (Electron's guard).
    msgSendPtr(alert, rt.selectors.get('addButtonWithTitle:'), nsString(title || '(empty)'));
  }
  // NSAlert gives Return to the first button and Esc only to one titled "Cancel" (Electron's fix).
  const nsButtons = rt.msgSend(alert, rt.selectors.get('buttons'));
  const setKey = (index: number, key: string): void => {
    const button = msgSendI64(nsButtons, rt.selectors.get('objectAtIndex:'), BigInt(index));
    msgSendPtr(button, rt.selectors.get('setKeyEquivalent:'), nsString(key));
  };
  const inRange = (index: number): boolean => index >= 0 && index < buttons.length;
  if (inRange(spec.defaultId)) {
    setKey(0, '');
    setKey(spec.defaultId, '\r');
  }
  if (buttons.length > 1 && inRange(spec.cancelId)) {
    setKey(spec.cancelId, '\u001b');
  }
  return alert;
};

/** Build (but do not run) a configured `NSOpenPanel`. Returns its handle, autoreleased. */
export const buildOpenPanel = (spec: OpenDialogSpec): Handle => {
  const rt = cocoa();
  const panel = rt.msgSend(rt.classes.get('NSOpenPanel'), rt.selectors.get('openPanel'));
  msgSendU8(panel, rt.selectors.get('setCanChooseFiles:'), spec.canChooseFiles ? 1 : 0);
  msgSendU8(panel, rt.selectors.get('setCanChooseDirectories:'), spec.canChooseDirectories ? 1 : 0);
  msgSendU8(
    panel,
    rt.selectors.get('setAllowsMultipleSelection:'),
    spec.allowsMultipleSelection ? 1 : 0,
  );
  msgSendU8(panel, rt.selectors.get('setCanCreateDirectories:'), spec.canCreateDirectories ? 1 : 0);
  if (spec.defaultPath.length > 0) {
    setDirectory(panel, spec.defaultPath);
  }
  if (spec.extensions.length > 0) {
    const types = nsArrayOfStrings(allowedFileTypes(spec.extensions));
    msgSendPtr(panel, rt.selectors.get('setAllowedFileTypes:'), types);
  }
  return panel;
};

/** Build (but do not run) a configured `NSSavePanel`. Returns its handle, autoreleased. */
export const buildSavePanel = (spec: SaveDialogSpec): Handle => {
  const rt = cocoa();
  const panel = rt.msgSend(rt.classes.get('NSSavePanel'), rt.selectors.get('savePanel'));
  const path = spec.defaultName;
  if (statSync(path, { throwIfNoEntry: false })?.isDirectory() === true) {
    setDirectory(panel, path);
  } else if (path.length > 0) {
    if (isAbsolute(path)) {
      setDirectory(panel, dirname(path));
    }
    msgSendPtr(panel, rt.selectors.get('setNameFieldStringValue:'), nsString(basename(path)));
  }
  if (spec.extensions.length > 0) {
    const types = nsArrayOfStrings(allowedFileTypes(spec.extensions));
    msgSendPtr(panel, rt.selectors.get('setAllowedFileTypes:'), types);
  }
  return panel;
};
