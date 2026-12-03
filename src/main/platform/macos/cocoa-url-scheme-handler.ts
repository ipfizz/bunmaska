import { ptr } from 'bun:ffi';
import { createLogger } from '../../../common/logger';
import type { BuiltProtocolResponse, NativeProtocol, NativeProtocolRequest } from '../native';
import { nsString, nsStringToString } from './cocoa-foundation';
import {
  msgSendI64,
  msgSendPtr,
  msgSendPtrI64,
  msgSendPtrI64Ptr,
  msgSendPtrI64PtrPtr,
  msgSendPtrPtr,
} from './cocoa-msgsend-variants';
import { nsDataToBytes } from './cocoa-native-image';
import { cocoa } from './cocoa-runtime';
import { defineObjcClass } from './cocoa-runtime-class';
import type { Handle } from './objc';

const log = createLogger('macos-url-scheme-handler');

const ERROR_DOMAIN = 'BunmaskaProtocol';
const ERROR_CODE_NO_HANDLER = -1100n; // NSURLErrorFileDoesNotExist

let dispatcher: NativeProtocol['dispatch'] = async () => undefined;

/**
 * Tasks awaiting an answer, each retained. WebKit raises an uncatchable
 * NSInternalInconsistencyException when a task it stopped is answered, so only a task
 * still in here is answered (`webView:stopURLSchemeTask:` removes it).
 */
const liveTasks = new Set<Handle>();

/** Fail `task` as declined. The catch covers JS/FFI errors only; an NSException aborts. */
const failTask = (task: Handle): void => {
  try {
    const rt = cocoa();
    const error = msgSendPtrI64Ptr(
      rt.classes.get('NSError'),
      rt.selectors.get('errorWithDomain:code:userInfo:'),
      nsString(ERROR_DOMAIN),
      ERROR_CODE_NO_HANDLER,
      0n,
    );
    msgSendPtr(task, rt.selectors.get('didFailWithError:'), error);
  } catch (caught) {
    log.warn('failTask: didFailWithError: threw', caught);
  }
};

/** An NSDictionary of NSStrings as a JS record; `{}` for nil. */
const stringDictionary = (dictionary: Handle): Record<string, string> => {
  const rt = cocoa();
  const entries: Record<string, string> = {};
  if (dictionary === 0n) {
    return entries;
  }
  const keys = rt.msgSend(dictionary, rt.selectors.get('allKeys'));
  const count = Number(rt.msgSend(keys, rt.selectors.get('count')));
  for (let i = 0; i < count; i += 1) {
    const key = msgSendI64(keys, rt.selectors.get('objectAtIndex:'), BigInt(i));
    const value = msgSendPtr(dictionary, rt.selectors.get('objectForKey:'), key);
    entries[nsStringToString(key)] = nsStringToString(value);
  }
  return entries;
};

const readRequest = (task: Handle): { request: NativeProtocolRequest; url: Handle } => {
  const rt = cocoa();
  const nsRequest = rt.msgSend(task, rt.selectors.get('request'));
  const url = rt.msgSend(nsRequest, rt.selectors.get('URL'));
  const body = rt.msgSend(nsRequest, rt.selectors.get('HTTPBody'));
  return {
    url,
    request: {
      url: nsStringToString(rt.msgSend(url, rt.selectors.get('absoluteString'))),
      method: nsStringToString(rt.msgSend(nsRequest, rt.selectors.get('HTTPMethod'))) || 'GET',
      headers: stringDictionary(rt.msgSend(nsRequest, rt.selectors.get('allHTTPHeaderFields'))),
      ...(body !== 0n ? { body: nsDataToBytes(body) } : {}),
    },
  };
};

/** NSHTTPURLResponse carries the status and headers; its MIME type comes from Content-Type. */
const serveTask = (task: Handle, url: Handle, built: BuiltProtocolResponse): void => {
  const rt = cocoa();
  // dataWithBytes:length: copies, so `bytes` only has to outlive this call.
  const bytes = built.bytes;
  const data = msgSendPtrI64(
    rt.classes.get('NSData'),
    rt.selectors.get('dataWithBytes:length:'),
    bytes.length === 0 ? 0n : BigInt(ptr(bytes)),
    BigInt(bytes.length),
  );
  const headers = rt.msgSend(rt.classes.get('NSMutableDictionary'), rt.selectors.get('dictionary'));
  const fields = { 'content-length': String(bytes.length), ...built.headers };
  for (const [name, value] of Object.entries(fields)) {
    msgSendPtrPtr(headers, rt.selectors.get('setObject:forKey:'), nsString(value), nsString(name));
  }
  const response = msgSendPtrI64PtrPtr(
    rt.msgSend(rt.classes.get('NSHTTPURLResponse'), rt.selectors.get('alloc')),
    rt.selectors.get('initWithURL:statusCode:HTTPVersion:headerFields:'),
    url,
    BigInt(built.status),
    nsString('HTTP/1.1'),
    headers,
  );
  msgSendPtr(task, rt.selectors.get('didReceiveResponse:'), response);
  rt.msgSend(response, rt.selectors.get('release'));
  msgSendPtr(task, rt.selectors.get('didReceiveData:'), data);
  rt.msgSend(task, rt.selectors.get('didFinish'));
};

/** Answer `task` unless WebKit stopped it meanwhile, then drop our retain. */
const settle = (task: Handle, url: Handle, built: BuiltProtocolResponse | undefined): void => {
  try {
    if (!liveTasks.delete(task)) {
      return;
    }
    if (built === undefined) {
      failTask(task);
    } else {
      serveTask(task, url, built);
    }
  } catch (caught) {
    log.warn('startURLSchemeTask: serving the answer threw; failing the task', caught);
    failTask(task);
  } finally {
    cocoa().msgSend(task, cocoa().selectors.get('release'));
  }
};

/** @internal `webView:startURLSchemeTask:`; never throws into the IMP, and answers later. */
export const handleStartTask = (task: Handle, dispatch: NativeProtocol['dispatch']): void => {
  let read: { request: NativeProtocolRequest; url: Handle };
  try {
    read = readRequest(task);
  } catch (caught) {
    log.warn('startURLSchemeTask: reading the request threw; failing the task', caught);
    failTask(task);
    return;
  }
  // Retained, so the task (and its request's URL) outlive an answer that comes later.
  cocoa().msgSend(task, cocoa().selectors.get('retain'));
  liveTasks.add(task);
  void dispatch(read.request).then(
    (built) => settle(task, read.url, built),
    () => settle(task, read.url, undefined),
  );
};

/** @internal `webView:stopURLSchemeTask:`: the page went away, so its answer must not be sent. */
export const handleStopTask = (task: Handle): void => {
  liveTasks.delete(task);
};

let handlerClass: Handle | undefined;

const ensureHandlerClass = (): Handle => {
  if (handlerClass !== undefined) {
    return handlerClass;
  }
  handlerClass = defineObjcClass('BunmaskaURLSchemeHandler', 'NSObject', [
    {
      selector: 'webView:startURLSchemeTask:',
      typeEncoding: 'v@:@@',
      args: ['object', 'object'],
      impl: (_self, _cmd, _webView, task) => {
        handleStartTask(task, dispatcher);
      },
    },
    {
      selector: 'webView:stopURLSchemeTask:',
      typeEncoding: 'v@:@@',
      args: ['object', 'object'],
      impl: (_self, _cmd, _webView, task) => {
        handleStopTask(task);
      },
    },
  ]);
  return handlerClass;
};

/** A `WKURLSchemeHandler` instance to set on a `WKWebViewConfiguration`. */
export type UrlSchemeHandler = {
  /** The Objective-C handler instance for `setURLSchemeHandler:forURLScheme:`. */
  readonly handle: Handle;
};

let shared: UrlSchemeHandler | undefined;

/** The process-wide handler every configuration shares; `dispatch` replaces the previous one. */
export const createUrlSchemeHandler = (dispatch: NativeProtocol['dispatch']): UrlSchemeHandler => {
  dispatcher = dispatch;
  if (shared === undefined) {
    const rt = cocoa();
    const alloc = rt.msgSend(ensureHandlerClass(), rt.selectors.get('alloc'));
    shared = { handle: rt.msgSend(alloc, rt.selectors.get('init')) };
  }
  return shared;
};
