import { CString, ptr, toArrayBuffer } from 'bun:ffi';
import { msgSendCStr, msgSendPtrI64, msgSendReturnsI64 } from './cocoa-msgsend-variants';
import { type Handle, ptrIn } from './objc';
import { cocoa } from './cocoa-runtime';

/** Create an autoreleased `NSString`: it lives until the enclosing autorelease pool drains. */
export const nsString = (value: string): Handle => {
  const rt = cocoa();
  return msgSendCStr(rt.classes.get('NSString'), rt.selectors.get('stringWithUTF8String:'), value);
};

/** Read an `NSString` back into a JS string; `''` for nil. */
export const nsStringToString = (handle: Handle): string => {
  if (handle === 0n) {
    return '';
  }
  const rt = cocoa();
  const utf8 = rt.msgSend(handle, rt.selectors.get('UTF8String'));
  if (utf8 === 0n) {
    return '';
  }
  return new CString(ptrIn(utf8)).toString();
};

/** Copy an `NSData`'s bytes out into an owned `Uint8Array` (empty when nil/empty). */
export const nsDataToBytes = (data: Handle): Uint8Array => {
  if (data === 0n) {
    return new Uint8Array(0);
  }
  const rt = cocoa();
  const length = Number(msgSendReturnsI64(data, rt.selectors.get('length')));
  if (length <= 0) {
    return new Uint8Array(0);
  }
  const bytesPtr = rt.msgSend(data, rt.selectors.get('bytes'));
  if (bytesPtr === 0n) {
    return new Uint8Array(0);
  }
  // Copy: the bytes belong to the NSData, which the caller may free right after.
  return new Uint8Array(toArrayBuffer(ptrIn(bytesPtr), 0, length).slice(0));
};

/** `[[NSData alloc] initWithBytes:length:]` (+1): it copies, so `bytes` need only outlive the call. */
export const nsDataFromBytes = (bytes: Uint8Array): Handle => {
  const rt = cocoa();
  const alloc = rt.msgSend(rt.classes.get('NSData'), rt.selectors.get('alloc'));
  const dataPtr = bytes.length === 0 ? 0n : BigInt(ptr(bytes));
  return msgSendPtrI64(
    alloc,
    rt.selectors.get('initWithBytes:length:'),
    dataPtr,
    BigInt(bytes.length),
  );
};
