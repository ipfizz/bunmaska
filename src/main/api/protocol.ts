import { extname } from 'node:path';
import { InvalidArgumentError } from '../../common/errors';
import { createLogger } from '../../common/logger';
import { warnInert } from '../member-shims';
import type { BuiltProtocolResponse, NativeProtocolRequest } from '../platform/native';
import { type App, app } from './app';

/** Bunmaska's own shape: string `data` is UTF-8 encoded, bytes go out verbatim; `mimeType` defaults to `text/html`. */
export type ProtocolResponse = {
  readonly data: string | Uint8Array;
  readonly mimeType?: string;
};

/** Electron's `GlobalRequest`: the page's URL, method, headers and body. */
export type ProtocolRequest = Request;

type ProtocolAnswer = Response | ProtocolResponse | undefined;

/** Electron's handler returns a `Response` or a `Promise` of one; `undefined` declines with a network error. */
export type ProtocolHandler = (
  request: ProtocolRequest,
) => ProtocolAnswer | Promise<ProtocolAnswer>;

export const DEFAULT_MIME_TYPE = 'text/html';

/** Canonical registry key: lowercased, trimmed, trailing `:` or `://` stripped. */
export const normalizeScheme = (scheme: string): string =>
  scheme
    .trim()
    .toLowerCase()
    .replace(/:(\/\/)?$/, '');

/** Lowercased scheme of `url`, or `undefined`; avoids `URL`, which rejects some custom schemes. */
export const schemeOfUrl = (url: string): string | undefined => {
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
  return match?.[1]?.toLowerCase();
};

const log = createLogger('protocol');

const toBytes = (data: string | Uint8Array): Uint8Array =>
  typeof data === 'string' ? new TextEncoder().encode(data) : data;

const isProtocolResponse = (value: unknown): value is ProtocolResponse => {
  const data = (value as { data?: unknown } | null)?.data;
  return typeof data === 'string' || data instanceof Uint8Array;
};

/** Chromium sniffs a response without a Content-Type; this takes the path's type, else `text/html`. */
const typeForPath = (url: string): string => {
  const path = URL.canParse(url) ? new URL(url).pathname : '';
  return extname(path) === '' ? DEFAULT_MIME_TYPE : Bun.file(path).type;
};

/** The handler's answer as the engine takes it; `undefined` when the handler declines. */
export const buildProtocolResponse = async (
  handler: ProtocolHandler,
  request: ProtocolRequest,
): Promise<BuiltProtocolResponse | undefined> => {
  const answer = await handler(request);
  if (answer === undefined) {
    return undefined;
  }
  if (answer instanceof Response) {
    if (answer.type === 'error') {
      return undefined; // Response.error(): a network error, as in Electron
    }
    const headers = Object.fromEntries(answer.headers);
    const mimeType = headers['content-type'] ?? typeForPath(request.url);
    return {
      status: answer.status,
      headers: { ...headers, 'content-type': mimeType },
      bytes: new Uint8Array(await answer.arrayBuffer()), // ponytail: buffered whole; stream large bodies
      mimeType,
    };
  }
  if (isProtocolResponse(answer)) {
    const mimeType = answer.mimeType ?? DEFAULT_MIME_TYPE;
    return {
      status: 200,
      headers: { 'content-type': mimeType },
      bytes: toBytes(answer.data),
      mimeType,
    };
  }
  throw new InvalidArgumentError(
    'protocol.handle: a handler must return a Response, { data, mimeType }, undefined, or a Promise of one',
  );
};

const toRequest = ({ url, method, headers, body }: NativeProtocolRequest): Request =>
  new Request(url, {
    method,
    headers,
    // slice(): a fresh ArrayBuffer-backed copy, the only Uint8Array the DOM's BodyInit accepts.
    ...(body !== undefined && method !== 'GET' && method !== 'HEAD' ? { body: body.slice() } : {}),
  });

const registry = new Map<string, ProtocolHandler>();

/** WKWebView raises an uncatchable NSInvalidArgumentException for these (`+handlesURLScheme:`). */
const ENGINE_SCHEMES: ReadonlySet<string> = new Set([
  'http',
  'https',
  'file',
  'about',
  'data',
  'blob',
  'ws',
  'wss',
  'javascript',
  'ftp',
  'applewebdata',
  'webkit-fake-url',
]);

/** Re-registering replaces the handler. Register BEFORE creating the window that serves the scheme. */
const handle = (scheme: string, handler: ProtocolHandler): void => {
  const normalized = normalizeScheme(scheme);
  if (!/^[a-z][a-z0-9+.-]*$/.test(normalized)) {
    throw new InvalidArgumentError(`protocol.handle: '${scheme}' is not a valid URL scheme`);
  }
  if (ENGINE_SCHEMES.has(normalized)) {
    throw new InvalidArgumentError(
      `protocol.handle: WebKit serves '${normalized}' itself and cannot intercept it; use a custom scheme`,
    );
  }
  registry.set(normalized, handler);
};

const unhandle = (scheme: string): void => {
  registry.delete(normalizeScheme(scheme));
};

const isProtocolHandled = (scheme: string): boolean => registry.has(normalizeScheme(scheme));

const getRegisteredSchemes = (): string[] => [...registry.keys()];

/** The scheme handler's answer; `undefined` for an unregistered scheme, a decline, or a handler that failed. */
export const dispatchProtocolRequest = async (
  request: NativeProtocolRequest,
): Promise<BuiltProtocolResponse | undefined> => {
  const scheme = schemeOfUrl(request.url);
  const handler = scheme === undefined ? undefined : registry.get(scheme);
  if (handler === undefined) {
    return undefined;
  }
  try {
    return await buildProtocolResponse(handler, toRequest(request));
  } catch (error) {
    log.warn(`protocol.handle('${scheme}') failed for ${request.url}`, error);
    return undefined;
  }
};

/** Electron's scheme privileges: accepted, while custom schemes keep WebKit's defaults. */
export type Privileges = {
  readonly standard?: boolean;
  readonly secure?: boolean;
  readonly bypassCSP?: boolean;
  readonly allowServiceWorkers?: boolean;
  readonly supportFetchAPI?: boolean;
  readonly corsEnabled?: boolean;
  readonly stream?: boolean;
  readonly codeCache?: boolean;
};

export type CustomScheme = {
  readonly scheme: string;
  readonly privileges?: Privileges;
};

/** `registerSchemesAsPrivileged` for `target`, with Electron's two errors. @internal */
export const registerPrivilegedSchemes = (
  target: App,
  customSchemes: readonly CustomScheme[],
): void => {
  if (target.isReady()) {
    throw new Error('protocol.registerSchemesAsPrivileged should be called before app is ready');
  }
  if (!Array.isArray(customSchemes)) {
    throw new InvalidArgumentError('Argument must be an array of custom schemes.');
  }
  warnInert('protocol.registerSchemesAsPrivileged');
};

/** Electron's `protocol`, for custom schemes only. */
export const protocol = {
  handle,
  unhandle,
  isProtocolHandled,
  getRegisteredSchemes,
  /** Before `ready` only, as in Electron; inert, warned once. */
  registerSchemesAsPrivileged: (customSchemes: readonly CustomScheme[]): void =>
    registerPrivilegedSchemes(app, customSchemes),
};
