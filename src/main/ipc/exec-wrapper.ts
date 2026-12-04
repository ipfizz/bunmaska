// executeJavaScript runs as the body of an async function the engine calls natively, which a
// page's Content-Security-Policy never governs. One expression is spliced into it, so it needs
// no eval; a statement list needs eval for its completion value, unless the backend can run it
// as a native program when the CSP refuses eval.

/** What the body resolves to when the page refuses eval: the code has not run. */
const REFUSED = '{"refused":true}';

export const CSP_REFUSED_MESSAGE =
  "executeJavaScript: this page's Content-Security-Policy has no 'unsafe-eval', which a script " +
  'of several statements needs here; pass one expression, such as an async arrow function call';

/** Leading whitespace and comments, to find the code's first token. */
const LEADING_NOISE = /^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;
/** As a script these are a block or a declaration; spliced as an expression they would change. */
const STATEMENT_START = /^(?:\{|function\b|class\b|async\s+function\b)/;
const TRAILING_SEMICOLON = /;\s*$/;

/** Whether `code` is one expression, so its completion value is its value, with no eval. */
export const isScriptExpression = (code: string): boolean => {
  const expression = code.replace(TRAILING_SEMICOLON, '');
  // A NUL would end the C string the engine receives.
  if (code.includes('\0') || STATEMENT_START.test(expression.replace(LEADING_NOISE, ''))) {
    return false;
  }
  try {
    // Parsing alone as a body rules out code that closes the parentheses and runs past them.
    new Function(expression);
    new Function(`return (\n${expression}\n)`);
    return true;
  } catch {
    return false;
  }
};

/** Awaits `run`'s value and resolves to `{"v": value}` as JSON, or `{"e": message}`. */
const SETTLE = `function (run) {
  var msg = function (e) {
    try { return String((e && e.message) || e); } catch (x) { return 'non-printable error'; }
  };
  var fail = function (e) { return JSON.stringify({ e: msg(e) }); };
  var done = function (v) {
    try { return JSON.stringify({ v: v }); }
    catch (e) { return JSON.stringify({ e: 'result is not JSON-serializable: ' + msg(e) }); }
  };
  try { return Promise.resolve(run.call(this)).then(done, fail); } catch (e) { return fail(e); }
}`;

/**
 * The async-function body for `code`; `this` must be the page's window. The user's code is
 * created at the body's top, where no wrapper variable is in scope.
 */
export const buildExecFunctionBody = (code: string): string => {
  if (isScriptExpression(code)) {
    const expression = code.replace(TRAILING_SEMICOLON, '');
    return `return (${SETTLE}).call(this, function () { return (\n${expression}\n); });`;
  }
  // Probed first, so a refusal never runs half of the code before failing.
  return `try { (0, eval)('0'); } catch (e) { return ${JSON.stringify(REFUSED)}; }
return (${SETTLE}).call(this, function () { return (0, eval)(${JSON.stringify(code)}); });`;
};

export type ExecOutcome =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'refused' };

export const decodeExecOutcome = (json: string): ExecOutcome => {
  const outcome = JSON.parse(json) as { v?: unknown; e?: unknown; refused?: unknown } | null;
  if (outcome?.refused === true) {
    return { kind: 'refused' };
  }
  if (typeof outcome?.e === 'string') {
    return { kind: 'error', message: outcome.e };
  }
  return { kind: 'value', value: outcome?.v };
};

/**
 * Runs `code` through the backend's native async-function call; a statement list the CSP
 * refuses eval for goes to `evaluateProgram` (a native, classic-script evaluation) when given.
 */
export const runExec = async (
  code: string,
  callAsync: (body: string) => Promise<string>,
  evaluateProgram?: (program: string) => Promise<unknown>,
): Promise<unknown> => {
  const outcome = decodeExecOutcome(await callAsync(buildExecFunctionBody(code)));
  if (outcome.kind === 'value') {
    return outcome.value;
  }
  if (outcome.kind === 'error') {
    throw new Error(outcome.message);
  }
  if (evaluateProgram === undefined || code.includes('\0')) {
    throw new Error(CSP_REFUSED_MESSAGE);
  }
  return evaluateProgram(code);
};

/**
 * For an engine with no native async-function call (WinCairo): runs `body` from a natively
 * evaluated program and posts `{ execId, outcome }` to the page-world `handlerName`.
 */
export const buildExecWrapper = (execId: number, handlerName: string, body: string): string => {
  const id = JSON.stringify(execId);
  const name = JSON.stringify(handlerName);
  return `(function () {
  var post = function (outcome) {
    try {
      window.webkit.messageHandlers[${name}].postMessage(JSON.stringify({ execId: ${id}, outcome: outcome }));
    } catch (e) {}
  };
  (async function () {
${body}
  }).call(window).then(post, function (e) { post(JSON.stringify({ e: String((e && e.message) || e) })); });
})();`;
};
