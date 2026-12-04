import { afterEach, describe, expect, test } from 'bun:test';
import { InvalidArgumentError } from '../../../../src/common/errors';
import { type LogRecord, resetLogger, setLogSink } from '../../../../src/common/logger';
import { App } from '../../../../src/main/api/app';
import { markAppReady } from '../../../../src/main/api/app-lifecycle';
import { resetInertWarningsForTesting } from '../../../../src/main/member-shims';
import {
  buildProtocolResponse,
  type CustomScheme,
  dispatchProtocolRequest,
  normalizeScheme,
  type ProtocolResponse,
  protocol,
  registerPrivilegedSchemes,
  schemeOfUrl,
} from '../../../../src/main/api/protocol';
import type { NativeProtocolRequest } from '../../../../src/main/platform/native';
import { settled } from '../../../helpers/settled';

const get = (url: string): NativeProtocolRequest => ({ url, method: 'GET', headers: {} });

afterEach(() => {
  // Each test starts from a clean registry so order does not matter.
  for (const scheme of protocol.getRegisteredSchemes()) {
    protocol.unhandle(scheme);
  }
});

describe('normalizeScheme', () => {
  test('lowercases and trims a scheme', () => {
    expect(normalizeScheme('  APP  ')).toBe('app');
  });

  test('strips a trailing :// or :', () => {
    expect(normalizeScheme('app://')).toBe('app');
    expect(normalizeScheme('app:')).toBe('app');
  });
});

describe('schemeOfUrl', () => {
  test('extracts the scheme from a full url', () => {
    expect(schemeOfUrl('app://host/index.html')).toBe('app');
  });

  test('lowercases the parsed scheme', () => {
    expect(schemeOfUrl('APP://Host/Path')).toBe('app');
  });

  test('returns undefined for a url with no scheme', () => {
    expect(schemeOfUrl('/no/scheme/here')).toBeUndefined();
  });
});

describe('buildProtocolResponse', () => {
  const request = new Request('app://host/');

  test('utf8-encodes a string body and defaults the mimeType to text/html', async () => {
    const built = await buildProtocolResponse(() => ({ data: 'hi' }), request);
    expect(built).toMatchObject({ status: 200, mimeType: 'text/html' });
    expect(Array.from(built?.bytes ?? [])).toEqual([104, 105]);
    expect(built?.headers['content-type']).toBe('text/html');
  });

  test('passes Uint8Array bytes through unchanged and honours an explicit mimeType', async () => {
    const raw = new Uint8Array([1, 2, 3]);
    const built = await buildProtocolResponse(
      () => ({ data: raw, mimeType: 'application/octet-stream' }),
      request,
    );
    expect(Array.from(built?.bytes ?? [])).toEqual([1, 2, 3]);
    expect(built?.mimeType).toBe('application/octet-stream');
  });

  test('returns undefined when the handler returns undefined', async () => {
    expect(await buildProtocolResponse(() => undefined, request)).toBeUndefined();
  });

  test('utf8-encodes multibyte characters by length, not character count', async () => {
    const built = await buildProtocolResponse(() => ({ data: '€' }), request);
    // U+20AC is three UTF-8 bytes.
    expect(built?.bytes.length).toBe(3);
  });

  test("serves Electron's Response with its status, headers and body", async () => {
    const built = await buildProtocolResponse(
      () =>
        new Response('nope', {
          status: 404,
          headers: { 'content-type': 'text/plain', 'access-control-allow-origin': '*' },
        }),
      request,
    );
    expect(built).toMatchObject({ status: 404, mimeType: 'text/plain' });
    expect(built?.headers['access-control-allow-origin']).toBe('*');
    expect(new TextDecoder().decode(built?.bytes)).toBe('nope');
  });

  test('Response.error() fails the request with a network error', async () => {
    expect(await buildProtocolResponse(() => Response.error(), request)).toBeUndefined();
  });

  test('awaits a handler that returns a Promise<Response>, as net.fetch handlers do', async () => {
    const built = await buildProtocolResponse(async () => new Response('later'), request);
    expect(new TextDecoder().decode(built?.bytes)).toBe('later');
  });

  test("a Response without a Content-Type takes its path's type, else text/html", async () => {
    const bytes = () => new Response(new Uint8Array([1]));
    const script = await buildProtocolResponse(bytes, new Request('app://host/assets/app.js'));
    expect(script?.mimeType).toStartWith('text/javascript');
    const route = await buildProtocolResponse(bytes, new Request('app://host/settings'));
    expect(route?.mimeType).toBe('text/html');
  });

  test('anything else fails the request with an error that names the shapes it takes', async () => {
    const wrong = () => ({ body: '<h1>hi</h1>' }) as unknown as ProtocolResponse;
    expect(await settled(buildProtocolResponse(wrong, request))).toThrow(/Response/);
  });
});

describe('protocol registry', () => {
  test('handle registers a scheme that isProtocolHandled then reports', () => {
    expect(protocol.isProtocolHandled('app')).toBe(false);
    protocol.handle('app', () => ({ data: 'x' }));
    expect(protocol.isProtocolHandled('app')).toBe(true);
  });

  test('handle normalizes the scheme so case/suffix do not matter', () => {
    protocol.handle('APP://', () => ({ data: 'x' }));
    expect(protocol.isProtocolHandled('app')).toBe(true);
    expect(protocol.getRegisteredSchemes()).toContain('app');
  });

  test('handle rejects schemes WebKit serves natively, before registering', () => {
    for (const scheme of ['https', 'HTTP://', 'file', 'about', 'data', 'blob', 'wss', 'ftp']) {
      expect(() => protocol.handle(scheme, () => undefined)).toThrow(InvalidArgumentError);
    }
    expect(protocol.getRegisteredSchemes()).toEqual([]);
  });

  test('handle rejects names that are not valid URL schemes', () => {
    for (const scheme of ['my_app', '1app', '', 'a b', 'app/x']) {
      expect(() => protocol.handle(scheme, () => undefined)).toThrow(InvalidArgumentError);
    }
  });

  test('handle accepts a custom scheme using + - and .', () => {
    protocol.handle('my-app+v1.x', () => undefined);
    expect(protocol.isProtocolHandled('my-app+v1.x')).toBe(true);
  });

  test('unhandle removes the scheme', () => {
    protocol.handle('app', () => ({ data: 'x' }));
    protocol.unhandle('app');
    expect(protocol.isProtocolHandled('app')).toBe(false);
  });

  test('getRegisteredSchemes lists every registered scheme', () => {
    protocol.handle('app', () => ({ data: 'a' }));
    protocol.handle('media', () => ({ data: 'b' }));
    const schemes = protocol.getRegisteredSchemes();
    expect(schemes).toContain('app');
    expect(schemes).toContain('media');
  });

  test('dispatch hands the handler the URL, method, headers and body the page sent', async () => {
    protocol.handle('app', async (request) => ({
      data: `${request.method} ${request.url} ${request.headers.get('x-token')} ${await request.text()}`,
    }));
    const built = await dispatchProtocolRequest({
      url: 'app://host/api',
      method: 'POST',
      headers: { 'x-token': 't1' },
      body: new TextEncoder().encode('{"a":1}'),
    });
    expect(new TextDecoder().decode(built?.bytes)).toBe('POST app://host/api t1 {"a":1}');
  });

  test('dispatch returns undefined for an unregistered scheme', async () => {
    expect(await dispatchProtocolRequest(get('nope://host/x'))).toBeUndefined();
  });

  test('dispatch returns undefined when the handler declines', async () => {
    protocol.handle('app', () => undefined);
    expect(await dispatchProtocolRequest(get('app://host/missing'))).toBeUndefined();
  });

  test('a handler that throws or rejects fails the request, logged, never an unhandled rejection', async () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    try {
      protocol.handle('app', () => {
        throw new Error('boom');
      });
      expect(await dispatchProtocolRequest(get('app://host/a'))).toBeUndefined();
      protocol.handle('app', () => Promise.reject(new Error('late boom')));
      expect(await dispatchProtocolRequest(get('app://host/b'))).toBeUndefined();
    } finally {
      resetLogger();
    }
    expect(records.map((record) => record.message)).toEqual([
      "protocol.handle('app') failed for app://host/a",
      "protocol.handle('app') failed for app://host/b",
    ]);
  });
});

describe('protocol.registerSchemesAsPrivileged', () => {
  test('accepts schemes before ready, warning once that they keep WebKit privileges', () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    try {
      const schemes = [{ scheme: 'app', privileges: { standard: true, secure: true } }];
      registerPrivilegedSchemes(new App(), schemes);
      registerPrivilegedSchemes(new App(), schemes);
      expect(records.map((r) => r.message)).toEqual([
        "protocol.registerSchemesAsPrivileged() has no effect in Bunmaska: custom schemes keep WebKit's default privileges",
      ]);
    } finally {
      resetLogger();
      resetInertWarningsForTesting();
    }
  });

  test('throws once the app is ready, as Electron does', () => {
    const ready = new App();
    markAppReady(ready);
    expect(() => registerPrivilegedSchemes(ready, [{ scheme: 'app' }])).toThrow(
      'protocol.registerSchemesAsPrivileged should be called before app is ready',
    );
  });

  test('rejects anything but an array of schemes', () => {
    const notAnArray = { scheme: 'app' } as unknown as CustomScheme[];
    expect(() => registerPrivilegedSchemes(new App(), notAnArray)).toThrow(
      'Argument must be an array of custom schemes.',
    );
  });
});
