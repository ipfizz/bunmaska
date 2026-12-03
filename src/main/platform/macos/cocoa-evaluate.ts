import { CString, FFIType } from 'bun:ffi';
import { type BlockArg, makeOneShotBlock } from './cocoa-block';
import { pageWorld } from './cocoa-content-world';
import { nsString, nsStringToString } from './cocoa-foundation';
import {
  msgSendI64,
  msgSendPtr,
  msgSendPtr4,
  msgSendPtr5,
  msgSendPtrReturnsU8,
  msgSendReturnsF64,
  msgSendReturnsI64,
  msgSendReturnsU8,
} from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { type Handle, ptrIn } from './objc';

// Native page-world evaluation, which a page's Content-Security-Policy never governs. A
// completion block's arguments are WebKit's until it returns: read them inside it, never later.

/** `WKErrorJavaScriptResultTypeIsUnsupported`: the value was a Promise, a node or a function. */
const WK_ERROR_UNSUPPORTED_RESULT = 5n;
/** WebKit hands a cyclic result back as a cyclic object graph. */
const MAX_RESULT_DEPTH = 64;

const isKind = (value: Handle, className: string): boolean => {
  const rt = cocoa();
  return (
    msgSendPtrReturnsU8(value, rt.selectors.get('isKindOfClass:'), rt.classes.get(className)) === 1
  );
};

/** Foundation objects from an evaluation, copied as JSON would copy the JavaScript value. */
const toJsValue = (value: Handle, depth = 0): unknown => {
  const rt = cocoa();
  const sel = (name: string): Handle => rt.selectors.get(name);
  if (depth > MAX_RESULT_DEPTH) {
    throw new Error('executeJavaScript: the result nests too deeply to copy');
  }
  if (value === 0n) {
    return undefined;
  }
  if (isKind(value, 'NSNull')) {
    return null;
  }
  if (isKind(value, 'NSString')) {
    return nsStringToString(value);
  }
  if (isKind(value, 'NSNumber')) {
    // A JavaScript boolean arrives as a CFBoolean, whose objCType is "c".
    if (new CString(ptrIn(rt.msgSend(value, sel('objCType')))).toString() === 'c') {
      return msgSendReturnsU8(value, sel('boolValue')) === 1;
    }
    const number = msgSendReturnsF64(value, sel('doubleValue'));
    return Number.isFinite(number) ? number : null;
  }
  if (isKind(value, 'NSDate')) {
    return new Date(msgSendReturnsF64(value, sel('timeIntervalSince1970')) * 1000).toISOString();
  }
  if (isKind(value, 'NSArray')) {
    const count = Number(rt.msgSend(value, sel('count')));
    return Array.from({ length: count }, (_, i) =>
      toJsValue(msgSendI64(value, sel('objectAtIndex:'), BigInt(i)), depth + 1),
    );
  }
  if (isKind(value, 'NSDictionary')) {
    const keys = rt.msgSend(value, sel('allKeys'));
    const entries: Array<[string, unknown]> = [];
    for (let i = 0; i < Number(rt.msgSend(keys, sel('count'))); i += 1) {
      const key = msgSendI64(keys, sel('objectAtIndex:'), BigInt(i));
      const item = msgSendPtr(value, sel('objectForKey:'), key);
      entries.push([nsStringToString(key), toJsValue(item, depth + 1)]);
    }
    return Object.fromEntries(entries);
  }
  return undefined;
};

/** The page's exception message when there is one, else the error's own description. */
const errorMessage = (error: Handle): string => {
  const rt = cocoa();
  const info = rt.msgSend(error, rt.selectors.get('userInfo'));
  const message =
    info === 0n
      ? 0n
      : msgSendPtr(
          info,
          rt.selectors.get('objectForKey:'),
          nsString('WKJavaScriptExceptionMessage'),
        );
  return nsStringToString(
    message !== 0n && isKind(message, 'NSString')
      ? message
      : rt.msgSend(error, rt.selectors.get('localizedDescription')),
  );
};

/** A completion block that settles from WebKit's `(result, NSError)`, read inside the block. */
const completionBlock = <T>(
  resolve: (value: T) => void,
  reject: (error: Error) => void,
  read: (result: Handle, error: Handle) => T,
): Handle =>
  makeOneShotBlock(
    (result: BlockArg, error: BlockArg) => {
      try {
        resolve(read(BigInt(result ?? 0), BigInt(error ?? 0)));
      } catch (cause) {
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    },
    [FFIType.u64, FFIType.u64],
  );

/** Calls `body` as an async function in the page world; resolves to its string result. */
export const callAsyncJavaScript = (webview: Handle, body: string): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const block = completionBlock(resolve, reject, (result, error) => {
      if (error !== 0n) {
        throw new Error(errorMessage(error));
      }
      return result !== 0n && isKind(result, 'NSString') ? nsStringToString(result) : '{}';
    });
    msgSendPtr5(
      webview,
      cocoa().selectors.get(
        'callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:',
      ),
      nsString(body),
      0n,
      0n,
      pageWorld(),
      block,
    );
  });

/** Runs `program` as a classic script in the page world; resolves to its completion value. */
export const evaluateProgram = (webview: Handle, program: string): Promise<unknown> =>
  new Promise<unknown>((resolve, reject) => {
    const block = completionBlock(resolve, reject, (result, error) => {
      if (error === 0n) {
        return toJsValue(result);
      }
      if (msgSendReturnsI64(error, cocoa().selectors.get('code')) === WK_ERROR_UNSUPPORTED_RESULT) {
        throw new Error(
          "executeJavaScript: under this page's Content-Security-Policy a script of several " +
            'statements must end in a plain value, not a Promise or a DOM object',
        );
      }
      throw new Error(errorMessage(error));
    });
    msgSendPtr4(
      webview,
      cocoa().selectors.get('evaluateJavaScript:inFrame:inContentWorld:completionHandler:'),
      nsString(program),
      0n,
      pageWorld(),
      block,
    );
  });
