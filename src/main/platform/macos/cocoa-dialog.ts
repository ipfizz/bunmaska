import { statSync } from 'node:fs';
import { basename, dirname, isAbsolute } from 'node:path';
import { nsString, nsStringToString } from './cocoa-foundation';
import { msgSendI64, msgSendPtr, msgSendReturnsI64, msgSendU8 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import type { MessageBoxSpec, MessageBoxType, OpenDialogSpec, SaveDialogSpec } from '../services';
import type { Handle } from './objc';

// build* is split from show* because runModal blocks in a nested modal loop that CI cannot dismiss.

/** `NSModalResponseOK` for save/open panels. */
const NS_MODAL_RESPONSE_OK = 1n;
/** `NSAlertFirstButtonReturn`; subsequent buttons are this + index. */
const NS_ALERT_FIRST_BUTTON_RETURN = 1000n;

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

/** Build (but do not run) an `NSAlert` for a message box. Returns its handle. */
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

/** Show a message box modally. Returns the index of the clicked button. */
export const showMessageBox = (spec: MessageBoxSpec): number => {
  const alert = buildAlert(spec);
  const response = msgSendReturnsI64(alert, cocoa().selectors.get('runModal'));
  cocoa().msgSend(alert, cocoa().selectors.get('release'));
  return Number(response - NS_ALERT_FIRST_BUTTON_RETURN);
};

/** Build (but do not run) a configured `NSOpenPanel`. Returns its handle. */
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

const readPanelURLs = (panel: Handle): string[] => {
  const rt = cocoa();
  const urls = rt.msgSend(panel, rt.selectors.get('URLs'));
  const count = Number(msgSendReturnsI64(urls, rt.selectors.get('count')));
  const paths: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const url = msgSendI64(urls, rt.selectors.get('objectAtIndex:'), BigInt(i));
    paths.push(nsStringToString(rt.msgSend(url, rt.selectors.get('path'))));
  }
  return paths;
};

/** Show an open dialog modally. Returns the selected paths (empty if cancelled). */
export const showOpenDialog = (spec: OpenDialogSpec): string[] => {
  const panel = buildOpenPanel(spec);
  const response = msgSendReturnsI64(panel, cocoa().selectors.get('runModal'));
  return response === NS_MODAL_RESPONSE_OK ? readPanelURLs(panel) : [];
};

/** Build (but do not run) a configured `NSSavePanel`. Returns its handle. */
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

/** Show a save dialog modally. Returns the chosen path, or `''` if cancelled. */
export const showSaveDialog = (spec: SaveDialogSpec): string => {
  const rt = cocoa();
  const panel = buildSavePanel(spec);
  const response = msgSendReturnsI64(panel, rt.selectors.get('runModal'));
  if (response !== NS_MODAL_RESPONSE_OK) {
    return '';
  }
  const url = rt.msgSend(panel, rt.selectors.get('URL'));
  return nsStringToString(rt.msgSend(url, rt.selectors.get('path')));
};

// Every panel above already runs modally, so Electron's *Sync forms are the same calls.
export const showMessageBoxSync = showMessageBox;
export const showOpenDialogSync = showOpenDialog;
export const showSaveDialogSync = showSaveDialog;
