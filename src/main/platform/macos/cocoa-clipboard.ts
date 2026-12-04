import type { ClipboardData } from '../services';
import { nsDataFromBytes, nsDataToBytes, nsString, nsStringToString } from './cocoa-foundation';
import { msgSendI64, msgSendPtr, msgSendPtrPtr, msgSendReturnsI64 } from './cocoa-msgsend-variants';
import { cocoaNativeImageBackend } from './cocoa-native-image';
import { cocoa } from './cocoa-runtime';

// NSPasteboard reads are synchronous and never wait on the run loop, unlike the Linux clipboard (D020).

const NS_PASTEBOARD_TYPE_STRING = 'public.utf8-plain-text';
const NS_PASTEBOARD_TYPE_HTML = 'public.html';
const NS_PASTEBOARD_TYPE_PNG = 'public.png';
const NS_PASTEBOARD_TYPE_TIFF = 'public.tiff';

/** Map common pasteboard UTIs to Electron-style format names; pass others through. */
const UTI_TO_FORMAT: Readonly<Record<string, string>> = {
  'public.utf8-plain-text': 'text/plain',
  'public.html': 'text/html',
  'public.png': 'image/png',
  'public.tiff': 'image/tiff',
  'public.rtf': 'text/rtf',
};

const generalPasteboard = (): bigint => {
  const rt = cocoa();
  return rt.msgSend(rt.classes.get('NSPasteboard'), rt.selectors.get('generalPasteboard'));
};

/** Read the clipboard's plain-text contents, or `''` if it holds no text. */
export const readText = (): string => {
  const rt = cocoa();
  const value = msgSendPtr(
    generalPasteboard(),
    rt.selectors.get('stringForType:'),
    nsString(NS_PASTEBOARD_TYPE_STRING),
  );
  return nsStringToString(value);
};

/** Replace the clipboard's contents with every given format, in one change. */
export const write = ({ text, html, image }: ClipboardData): void => {
  const rt = cocoa();
  const pasteboard = generalPasteboard();
  rt.msgSend(pasteboard, rt.selectors.get('clearContents'));
  const setString = (value: string, uti: string): void => {
    msgSendPtrPtr(
      pasteboard,
      rt.selectors.get('setString:forType:'),
      nsString(value),
      nsString(uti),
    );
  };
  if (text !== undefined) {
    setString(text, NS_PASTEBOARD_TYPE_STRING);
  }
  if (html !== undefined) {
    setString(html, NS_PASTEBOARD_TYPE_HTML);
  }
  if (image !== undefined) {
    const data = nsDataFromBytes(image);
    msgSendPtrPtr(
      pasteboard,
      rt.selectors.get('setData:forType:'),
      data,
      nsString(NS_PASTEBOARD_TYPE_PNG),
    );
    rt.msgSend(data, rt.selectors.get('release')); // the pasteboard keeps its own reference
  }
};

/** Replace the clipboard's contents with `text` as plain text. */
export const writeText = (text: string): void => write({ text });

/** Read the clipboard's HTML markup, or `''` if it holds no HTML. */
export const readHTML = (): string => {
  const rt = cocoa();
  const value = msgSendPtr(
    generalPasteboard(),
    rt.selectors.get('stringForType:'),
    nsString(NS_PASTEBOARD_TYPE_HTML),
  );
  return nsStringToString(value);
};

/** Replace the clipboard's contents with `markup` as HTML. */
export const writeHTML = (markup: string): void => write({ html: markup });

const readData = (uti: string): Uint8Array =>
  nsDataToBytes(
    msgSendPtr(generalPasteboard(), cocoa().selectors.get('dataForType:'), nsString(uti)),
  );

/** Read the clipboard's image as PNG bytes (TIFF-only images are transcoded), or empty if none. */
export const readImage = (): Uint8Array => {
  const png = readData(NS_PASTEBOARD_TYPE_PNG);
  if (png.length > 0) {
    return png;
  }
  const tiff = readData(NS_PASTEBOARD_TYPE_TIFF);
  if (tiff.length === 0) {
    return tiff;
  }
  const { handle } = cocoaNativeImageBackend.decode(tiff);
  const encoded = cocoaNativeImageBackend.encodePng(handle);
  cocoa().msgSend(handle, cocoa().selectors.get('release')); // a nil receiver is a no-op
  return encoded;
};

/** Replace the clipboard's contents with `png` (PNG-encoded image bytes). */
export const writeImage = (png: Uint8Array): void => write({ image: png });

/** The format names currently on the clipboard (Electron's `availableFormats`). */
export const availableFormats = (): string[] => {
  const rt = cocoa();
  const types = rt.msgSend(generalPasteboard(), rt.selectors.get('types'));
  if (types === 0n) {
    return [];
  }
  const count = Number(msgSendReturnsI64(types, rt.selectors.get('count')));
  const formats: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const uti = nsStringToString(msgSendI64(types, rt.selectors.get('objectAtIndex:'), BigInt(i)));
    if (uti.length > 0) {
      formats.push(UTI_TO_FORMAT[uti] ?? uti);
    }
  }
  return formats;
};

export const clear = (): void => {
  cocoa().msgSend(generalPasteboard(), cocoa().selectors.get('clearContents'));
};
