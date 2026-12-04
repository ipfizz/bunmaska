import { statSync } from 'node:fs';
import { basename, dirname, isAbsolute } from 'node:path';
import { nsDataFromBytes, nsString } from './cocoa-foundation';
import {
  msgSendI64,
  msgSendPtr,
  msgSendReturnsI64,
  msgSendReturnsU8,
  msgSendSize,
  msgSendU8,
} from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import type { MessageBoxSpec, MessageBoxType, OpenDialogSpec, SaveDialogSpec } from '../services';
import type { Handle } from './objc';

// Building is apart from running (cocoa-dialog-run.ts), so a test can check a dialog it never shows.

const NS_CONTROL_STATE_VALUE_ON = 1n;

const sel = (name: string): Handle => cocoa().selectors.get(name);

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
  const array = cocoa().msgSend(cocoa().classes.get('NSMutableArray'), sel('array'));
  for (const s of strings) {
    msgSendPtr(array, sel('addObject:'), nsString(s));
  }
  return array;
};

const setText = (target: Handle, selector: string, text: string | undefined): void => {
  if (text !== undefined && text.length > 0) {
    msgSendPtr(target, sel(selector), nsString(text));
  }
};

const setDirectory = (panel: Handle, path: string): void => {
  const url = msgSendPtr(cocoa().classes.get('NSURL'), sel('fileURLWithPath:'), nsString(path));
  msgSendPtr(panel, sel('setDirectoryURL:'), url);
};

/** Build (but do not run) an `NSAlert` for a message box. Returns its handle, +1. */
export const buildAlert = (spec: MessageBoxSpec): Handle => {
  const rt = cocoa();
  const alert = rt.msgSend(rt.msgSend(rt.classes.get('NSAlert'), sel('alloc')), sel('init'));
  msgSendPtr(alert, sel('setMessageText:'), nsString(spec.message));
  msgSendPtr(alert, sel('setInformativeText:'), nsString(spec.detail));
  const style = alertStyleForType(spec.type);
  if (style !== undefined) {
    msgSendI64(alert, sel('setAlertStyle:'), style);
  }
  const buttons = spec.buttons.length > 0 ? spec.buttons : ['OK'];
  for (const title of buttons) {
    // An empty title crashes AppKit (Electron's guard).
    msgSendPtr(alert, sel('addButtonWithTitle:'), nsString(title || '(empty)'));
  }
  // NSAlert gives Return to the first button and Esc only to one titled "Cancel" (Electron's fix).
  const nsButtons = rt.msgSend(alert, sel('buttons'));
  const setKey = (index: number, key: string): void => {
    const button = msgSendI64(nsButtons, sel('objectAtIndex:'), BigInt(index));
    msgSendPtr(button, sel('setKeyEquivalent:'), nsString(key));
  };
  const inRange = (index: number): boolean => index >= 0 && index < buttons.length;
  if (inRange(spec.defaultId)) {
    setKey(0, '');
    setKey(spec.defaultId, '\r');
  }
  if (buttons.length > 1 && inRange(spec.cancelId)) {
    setKey(spec.cancelId, '\u001b');
  }
  if (spec.checkboxLabel !== undefined && spec.checkboxLabel.length > 0) {
    msgSendU8(alert, sel('setShowsSuppressionButton:'), 1);
    const checkbox = rt.msgSend(alert, sel('suppressionButton'));
    msgSendPtr(checkbox, sel('setTitle:'), nsString(spec.checkboxLabel));
    msgSendI64(checkbox, sel('setState:'), spec.checkboxChecked ? NS_CONTROL_STATE_VALUE_ON : 0n);
  }
  if (spec.icon !== undefined) {
    const data = nsDataFromBytes(spec.icon);
    const image = msgSendPtr(
      rt.msgSend(rt.classes.get('NSImage'), sel('alloc')),
      sel('initWithData:'),
      data,
    );
    rt.msgSend(data, sel('release'));
    if (image !== 0n) {
      msgSendPtr(alert, sel('setIcon:'), image);
      rt.msgSend(image, sel('release'));
    }
  }
  if (spec.textWidth !== undefined && spec.textWidth > 0) {
    // Electron's way: an empty accessory view as wide as the text should be.
    const view = rt.msgSend(rt.msgSend(rt.classes.get('NSView'), sel('alloc')), sel('init'));
    msgSendSize(view, sel('setFrameSize:'), spec.textWidth, 0);
    msgSendPtr(alert, sel('setAccessoryView:'), view);
    rt.msgSend(view, sel('release'));
  }
  return alert;
};

/** Whether the alert's checkbox is ticked; `false` when it shows none. */
export const isCheckboxChecked = (alert: Handle): boolean =>
  msgSendReturnsU8(alert, sel('showsSuppressionButton')) === 1 &&
  msgSendReturnsI64(cocoa().msgSend(alert, sel('suppressionButton')), sel('state')) ===
    NS_CONTROL_STATE_VALUE_ON;

/** Electron's SetupDialog, for what open and save panels share. */
const setUpPanel = (panel: Handle, spec: OpenDialogSpec | SaveDialogSpec): void => {
  setText(panel, 'setTitle:', spec.title);
  setText(panel, 'setPrompt:', spec.buttonLabel);
  setText(panel, 'setMessage:', spec.message);
  if (spec.showHiddenFiles === true) {
    msgSendU8(panel, sel('setShowsHiddenFiles:'), 1);
  }
  if (spec.treatPackageAsDirectory === true) {
    msgSendU8(panel, sel('setTreatsFilePackagesAsDirectories:'), 1);
  }
  // Before a save panel's name: setting the types can rewrite the name's extension (Electron).
  if (spec.extensions.length > 0) {
    const types = nsArrayOfStrings(allowedFileTypes(spec.extensions));
    msgSendPtr(panel, sel('setAllowedFileTypes:'), types);
  }
  // Else the default name's extension is not the saved file's (Electron).
  msgSendU8(panel, sel('setExtensionHidden:'), 0);
};

/** Build (but do not run) a configured `NSOpenPanel`. Returns its handle, autoreleased. */
export const buildOpenPanel = (spec: OpenDialogSpec): Handle => {
  const panel = cocoa().msgSend(cocoa().classes.get('NSOpenPanel'), sel('openPanel'));
  msgSendU8(panel, sel('setCanChooseFiles:'), spec.canChooseFiles ? 1 : 0);
  msgSendU8(panel, sel('setCanChooseDirectories:'), spec.canChooseDirectories ? 1 : 0);
  msgSendU8(panel, sel('setAllowsMultipleSelection:'), spec.allowsMultipleSelection ? 1 : 0);
  msgSendU8(panel, sel('setCanCreateDirectories:'), spec.canCreateDirectories ? 1 : 0);
  if (spec.noResolveAliases === true) {
    msgSendU8(panel, sel('setResolvesAliases:'), 0);
  }
  setUpPanel(panel, spec);
  if (spec.defaultPath.length > 0) {
    setDirectory(panel, spec.defaultPath);
  }
  return panel;
};

/** Build (but do not run) a configured `NSSavePanel`. Returns its handle, autoreleased. */
export const buildSavePanel = (spec: SaveDialogSpec): Handle => {
  const panel = cocoa().msgSend(cocoa().classes.get('NSSavePanel'), sel('savePanel'));
  setText(panel, 'setNameFieldLabel:', spec.nameFieldLabel);
  msgSendU8(panel, sel('setShowsTagField:'), spec.showsTagField === false ? 0 : 1);
  if (spec.canCreateDirectories === true) {
    msgSendU8(panel, sel('setCanCreateDirectories:'), 1);
  }
  setUpPanel(panel, spec);
  const path = spec.defaultName;
  if (statSync(path, { throwIfNoEntry: false })?.isDirectory() === true) {
    setDirectory(panel, path);
  } else if (path.length > 0) {
    if (isAbsolute(path)) {
      setDirectory(panel, dirname(path));
    }
    msgSendPtr(panel, sel('setNameFieldStringValue:'), nsString(basename(path)));
  }
  return panel;
};
