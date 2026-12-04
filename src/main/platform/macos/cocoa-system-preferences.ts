import { FFIType, read } from 'bun:ffi';
import { dlopen } from '../dlopen';
import { libraryAccessor } from '../library-accessor';
import type { MediaAccessStatus, SystemPreferencesBackend, UserDefaultType } from '../services';
import { makeOneShotBlock } from './cocoa-block';
import { nsDataToBytes, nsString, nsStringToString } from './cocoa-foundation';
import {
  msgSendPtr,
  msgSendPtrI64Ptr,
  msgSendPtrPtr,
  msgSendPtrReturnsF64,
  msgSendPtrReturnsU8,
  msgSendReturnsF64,
  msgSendU8,
} from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { loadCoreGraphicsFFI } from './core-graphics-ffi';
import { dataSymbolAddress, type Handle } from './objc';

const AVFOUNDATION_PATH = '/System/Library/Frameworks/AVFoundation.framework/AVFoundation';
const APPLICATION_SERVICES_PATH =
  '/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices';

/** `AVAuthorizationStatus` 0-3, as Electron names them. */
const AUTHORIZATION: readonly MediaAccessStatus[] = [
  'not-determined',
  'restricted',
  'denied',
  'granted',
];

const sel = (name: string): Handle => cocoa().selectors.get(name);

const loadAccessibility = libraryAccessor('macos', 'ApplicationServices accessibility', () =>
  dlopen(APPLICATION_SERVICES_PATH, {
    // (options:CFDictionaryRef[u64]) -> Boolean[u8].
    AXIsProcessTrustedWithOptions: { args: [FFIType.u64], returns: FFIType.u8 },
  }),
);

/** The `AVMediaType` NSString; reading it also loads AVFoundation, where `AVCaptureDevice` lives. */
const avMediaType = (mediaType: 'microphone' | 'camera'): Handle =>
  read.u64(
    dataSymbolAddress(
      AVFOUNDATION_PATH,
      mediaType === 'camera' ? 'AVMediaTypeVideo' : 'AVMediaTypeAudio',
    ),
    0,
  );

const captureDevice = (): Handle => cocoa().classes.get('AVCaptureDevice');

const getMediaAccessStatus = (mediaType: 'microphone' | 'camera' | 'screen'): MediaAccessStatus => {
  if (mediaType === 'screen') {
    // Chromium's answer: macOS reports screen recording as allowed or not, never undetermined.
    return loadCoreGraphicsFFI().symbols.CGPreflightScreenCaptureAccess() === 1
      ? 'granted'
      : 'denied';
  }
  const media = avMediaType(mediaType);
  const status = msgSendPtr(captureDevice(), sel('authorizationStatusForMediaType:'), media);
  return AUTHORIZATION[Number(status)] ?? 'unknown';
};

/** AVFoundation answers on a queue of its own, so the Block is threadsafe. */
const askForMediaAccess = (mediaType: 'microphone' | 'camera'): Promise<boolean> =>
  new Promise((resolve) => {
    const media = avMediaType(mediaType);
    const done = makeOneShotBlock((granted) => resolve(Number(granted) !== 0), [FFIType.u8], {
      threadsafe: true,
    });
    msgSendPtrPtr(
      captureDevice(),
      sel('requestAccessForMediaType:completionHandler:'),
      media,
      done,
    );
  });

const isTrustedAccessibilityClient = (prompt: boolean): boolean => {
  const rt = cocoa();
  const key = read.u64(
    dataSymbolAddress(APPLICATION_SERVICES_PATH, 'kAXTrustedCheckOptionPrompt'),
    0,
  );
  const value = msgSendU8(rt.classes.get('NSNumber'), sel('numberWithBool:'), prompt ? 1 : 0);
  const options = msgSendPtrPtr(
    rt.classes.get('NSDictionary'),
    sel('dictionaryWithObject:forKey:'),
    value,
    key,
  );
  return loadAccessibility().symbols.AXIsProcessTrustedWithOptions(options) !== 0;
};

/** A property list as JSON, through NSJSONSerialization as Electron does; `undefined` if it has none. */
const plistToJson = (object: Handle): unknown => {
  const rt = cocoa();
  const json = rt.classes.get('NSJSONSerialization');
  // dataWithJSONObject: raises (an abort under FFI) on a date or data value: check first.
  if (object === 0n || msgSendPtrReturnsU8(json, sel('isValidJSONObject:'), object) !== 1) {
    return undefined;
  }
  const data = msgSendPtrI64Ptr(json, sel('dataWithJSONObject:options:error:'), object, 0n, 0n);
  const bytes = nsDataToBytes(data);
  return bytes.length > 0 ? JSON.parse(new TextDecoder().decode(bytes)) : undefined;
};

const getUserDefault = (key: string, type: UserDefaultType): unknown => {
  const rt = cocoa();
  const defaults = rt.msgSend(rt.classes.get('NSUserDefaults'), sel('standardUserDefaults'));
  const name = nsString(key);
  const object = (getter: string): Handle => msgSendPtr(defaults, sel(getter), name);
  switch (type) {
    case 'string':
      return nsStringToString(object('stringForKey:'));
    case 'boolean':
      return msgSendPtrReturnsU8(defaults, sel('boolForKey:'), name) === 1;
    case 'integer':
      return Number(BigInt.asIntN(64, object('integerForKey:')));
    case 'float':
      // floatForKey: returns a C float, which no msgSend variant reads; this is the same value.
      return Math.fround(msgSendPtrReturnsF64(defaults, sel('doubleForKey:'), name));
    case 'double':
      return msgSendPtrReturnsF64(defaults, sel('doubleForKey:'), name);
    case 'url': {
      const url = object('URLForKey:');
      return url === 0n ? '' : nsStringToString(rt.msgSend(url, sel('absoluteString')));
    }
    case 'array': {
      const value = plistToJson(object('arrayForKey:'));
      return Array.isArray(value) ? value : [];
    }
    case 'dictionary': {
      const value = plistToJson(object('dictionaryForKey:'));
      return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
    }
    default:
      return undefined;
  }
};

/** Electron's: the accent color in device RGB, each channel rounded to a byte, as `RRGGBBAA`. */
const getAccentColor = (): string => {
  const rt = cocoa();
  const accent = rt.msgSend(rt.classes.get('NSColor'), sel('controlAccentColor'));
  const space = rt.msgSend(rt.classes.get('NSColorSpace'), sel('deviceRGBColorSpace'));
  const color = msgSendPtr(accent, sel('colorUsingColorSpace:'), space);
  return ['redComponent', 'greenComponent', 'blueComponent', 'alphaComponent']
    .map((component) => {
      const byte = Math.round(255 * msgSendReturnsF64(color, sel(component)));
      return Math.min(255, Math.max(0, byte)).toString(16).toUpperCase().padStart(2, '0');
    })
    .join('');
};

export const macosSystemPreferencesBackend: SystemPreferencesBackend = {
  getMediaAccessStatus,
  askForMediaAccess,
  isTrustedAccessibilityClient,
  getUserDefault,
  getAccentColor,
};
