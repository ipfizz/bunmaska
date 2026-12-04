import { FFIType, JSCallback, type Pointer } from 'bun:ffi';
import { reportingThrows } from '../../../common/report-error';
import { wkRelease, wkString, wkStringToJs } from './webkit-string';
import { loadOptionalWebKit2, loadWebKit2 } from './webkit2-ffi';

// Native main-frame evaluation in the page world, which a page's Content-Security-Policy never
// governs (WP15's macOS/Linux path). A result is WebKit's until the completion returns: read it
// inside, never later.

type EvaluateApi = NonNullable<ReturnType<typeof loadOptionalWebKit2>['evaluate']>;

/** Each call in flight, by the `context` WebKit hands back with its result. */
const pending = new Map<number, (result: Pointer | null) => void>();
let lastContext = 0;
/** One completion for every call, never closed: WebKit may answer after a window closed (D043). */
let completion: JSCallback | undefined;

const completionPointer = (): Pointer => {
  completion ??= new JSCallback(
    reportingThrows((result: Pointer | null, _error: Pointer | null, context: Pointer | null) => {
      const settle = pending.get(Number(context));
      pending.delete(Number(context));
      settle?.(result);
    }),
    { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.void },
  );
  if (completion.ptr === null) {
    throw new Error('executeJavaScript failed: no completion trampoline');
  }
  return completion.ptr;
};

/** Starts one evaluation; `read` turns WebKit's result into the call's value, inside the completion. */
const evaluate = <T>(
  start: (context: Pointer, callback: Pointer) => void,
  read: (result: Pointer | null) => T,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    lastContext += 1;
    const context = lastContext;
    pending.set(context, (result) => {
      try {
        resolve(read(result));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    try {
      start(context as Pointer, completionPointer());
    } catch (error) {
      pending.delete(context);
      throw error;
    }
  });

/** WebKit hands a cyclic result back as a cyclic graph. */
const MAX_RESULT_DEPTH = 64;

/** A WK value as the JSON copy of the JavaScript value; anything else is `undefined`. */
const toJsValue = (api: EvaluateApi, ref: Pointer | null, depth = 0): unknown => {
  if (depth > MAX_RESULT_DEPTH) {
    throw new Error('executeJavaScript: the result nests too deeply to copy');
  }
  if (ref === null) {
    return undefined;
  }
  const wk = loadWebKit2().symbols;
  const type = wk.WKGetTypeID(ref);
  if (type === wk.WKStringGetTypeID()) {
    return wkStringToJs(ref);
  }
  if (type === api.WKDoubleGetTypeID()) {
    const number = api.WKDoubleGetValue(ref);
    return Number.isFinite(number) ? number : null;
  }
  if (type === api.WKBooleanGetTypeID()) {
    return api.WKBooleanGetValue(ref);
  }
  if (type === api.WKUInt64GetTypeID()) {
    return Number(api.WKUInt64GetValue(ref));
  }
  if (type === api.WKArrayGetTypeID()) {
    return Array.from({ length: Number(api.WKArrayGetSize(ref)) }, (_, i) =>
      toJsValue(api, api.WKArrayGetItemAtIndex(ref, BigInt(i)), depth + 1),
    );
  }
  if (type === api.WKDictionaryGetTypeID()) {
    const keys = api.WKDictionaryCopyKeys(ref);
    try {
      const count = keys === null ? 0 : Number(api.WKArrayGetSize(keys));
      const entries: Array<[string, unknown]> = [];
      for (let i = 0; i < count && keys !== null; i += 1) {
        const key = api.WKArrayGetItemAtIndex(keys, BigInt(i));
        if (key !== null) {
          entries.push([
            wkStringToJs(key),
            toJsValue(api, api.WKDictionaryGetItemForKey(ref, key), depth + 1),
          ]);
        }
      }
      return Object.fromEntries(entries);
    } finally {
      wkRelease(keys);
    }
  }
  return undefined;
};

/**
 * `program` in a try block: a statement list keeps its completion value there, and a throw
 * completes as `[sentinel, message]` instead of the NULL WinCairo reports for a throw and for
 * `undefined` alike. `let`/`const` stay local to the call, as in the eval path.
 */
export const wrapProgram = (program: string, sentinel: string): string =>
  `try {\n${program}\n} catch (e) { [${JSON.stringify(sentinel)}, String((e && e.message) || e)] }`;

/** The program's value, or its throw from {@link wrapProgram}'s sentinel pair. */
export const programOutcome = (value: unknown, sentinel: string): unknown => {
  if (Array.isArray(value) && value.length === 2 && value[0] === sentinel) {
    throw new Error(String(value[1]));
  }
  return value;
};

/** The calls, or `undefined` on an engine without them (the page-world exec channel stands in). */
export const nativeEvaluation = (): EvaluateApi | undefined => loadOptionalWebKit2().evaluate;

/** `body` as an async function in the main frame's page world; resolves to the string it returns. */
export const callAsyncInPage = (api: EvaluateApi, page: Pointer, body: string): Promise<string> =>
  evaluate(
    (context, callback) => {
      const script = wkString(body);
      const noArguments = api.WKDictionaryCreate(null, null, 0n);
      try {
        api.WKPageCallAsyncJavaScript(page, script, noArguments, null, context, callback);
      } finally {
        wkRelease(script);
        wkRelease(noArguments);
      }
    },
    (result) => {
      if (result === null) {
        throw new Error('executeJavaScript failed: the page navigated away or closed');
      }
      return String(toJsValue(api, result));
    },
  );

/** `program` as a classic script in the main frame's page world; resolves to its completion value. */
export const evaluateInPage = (
  api: EvaluateApi,
  page: Pointer,
  program: string,
): Promise<unknown> => {
  // A syntax error would come back as the same NULL as `undefined`: reject it here, as Electron does.
  new Function(program);
  const sentinel = `bunmaska-exec-error-${crypto.randomUUID()}`;
  return evaluate(
    (context, callback) => {
      const script = wkString(wrapProgram(program, sentinel));
      try {
        loadWebKit2().symbols.WKPageEvaluateJavaScriptInMainFrame(page, script, context, callback);
      } finally {
        wkRelease(script);
      }
    },
    (result) => programOutcome(toJsValue(api, result), sentinel),
  );
};
