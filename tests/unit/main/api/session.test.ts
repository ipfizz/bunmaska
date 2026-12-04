import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { InvalidArgumentError, UnsupportedPlatformError } from '../../../../src/common/errors';
import type { Cookie, CookieFilter } from '../../../../src/common/cookie-util';
import {
  resetSessionForTesting,
  Session,
  session,
  setSessionBackendForTesting,
} from '../../../../src/main/api/session';
import { app, resetAppForTesting } from '../../../../src/main/api/app';
import { setNativeAppForTesting } from '../../../../src/main/native-app';
import type { SessionBackend } from '../../../../src/main/platform/services';
import { settled } from '../../../helpers/settled';

/** A fake backend recording calls; every method resolves unless overridden. */
const fakeBackend = (overrides: Partial<SessionBackend> = {}) => {
  const calls: { getCookies: CookieFilter[]; setCookie: Cookie[]; removeCookie: string[][] } = {
    getCookies: [],
    setCookie: [],
    removeCookie: [],
  };
  const backend: SessionBackend = {
    clearStorageData: () => Promise.resolve(),
    getCookies: (filter) => {
      calls.getCookies.push(filter);
      return Promise.resolve([]);
    },
    setCookie: (cookie) => {
      calls.setCookie.push(cookie);
      return Promise.resolve();
    },
    removeCookie: (url, name) => {
      calls.removeCookie.push([url, name]);
      return Promise.resolve();
    },
    ...overrides,
  };
  setSessionBackendForTesting(backend);
  return calls;
};

afterEach(() => {
  resetSessionForTesting(session.defaultSession);
  setSessionBackendForTesting(undefined);
});

describe('session.defaultSession', () => {
  test('exposes a default Session instance', () => {
    expect(session.defaultSession).toBeInstanceOf(Session);
  });

  describe('user agent', () => {
    const ENGINE_UA = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko)';

    beforeEach(() => {
      setNativeAppForTesting({
        start: () => undefined,
        onReady: () => undefined,
        quit: () => undefined,
        createWindow: () => {
          throw new Error('createWindow unused');
        },
        defaultUserAgent: () => ENGINE_UA,
      });
    });

    afterEach(() => {
      setNativeAppForTesting(undefined);
      resetAppForTesting(app);
    });

    test("is the engine's own until set, so Electron's append idiom keeps its tokens", () => {
      const ses = session.defaultSession;
      expect(ses.getUserAgent()).toBe(ENGINE_UA);
      ses.setUserAgent(`${ses.getUserAgent()} MyApp/1.2`);
      expect(ses.getUserAgent()).toBe(`${ENGINE_UA} MyApp/1.2`);
    });

    test('falls back to app.userAgentFallback, as in Electron', () => {
      app.userAgentFallback = 'Fallback/1.0';
      expect(session.defaultSession.getUserAgent()).toBe('Fallback/1.0');
    });

    test('the test reset clears the override', () => {
      session.defaultSession.setUserAgent('Bunmaska/1.0');
      resetSessionForTesting(session.defaultSession);
      expect(session.defaultSession.getUserAgent()).toBe(ENGINE_UA);
    });
  });

  test('clearStorageData delegates to the native backend', async () => {
    let called = 0;
    fakeBackend({
      clearStorageData: () => {
        called += 1;
        return Promise.resolve();
      },
    });
    await session.defaultSession.clearStorageData();
    expect(called).toBe(1);
  });

  test('clearStorageData rejects a storages or origin filter instead of clearing everything', async () => {
    let called = 0;
    fakeBackend({
      clearStorageData: () => {
        called += 1;
        return Promise.resolve();
      },
    });
    expect(
      await settled(session.defaultSession.clearStorageData({ storages: ['cookies'] })),
    ).toThrow(UnsupportedPlatformError);
    expect(
      await settled(session.defaultSession.clearStorageData({ origin: 'https://example.com' })),
    ).toThrow(UnsupportedPlatformError);
    expect(called).toBe(0);
  });
});

describe('session.defaultSession.cookies', () => {
  test('get passes the filter through to the backend', async () => {
    const calls = fakeBackend();
    await session.defaultSession.cookies.get({ name: 'sid', url: 'https://example.com/' });
    expect(calls.getCookies).toEqual([{ name: 'sid', url: 'https://example.com/' }]);
  });

  test('get with no filter passes an empty filter', async () => {
    const calls = fakeBackend();
    await session.defaultSession.cookies.get();
    expect(calls.getCookies).toEqual([{}]);
  });

  test('set normalizes details into a full cookie for the backend', async () => {
    const calls = fakeBackend();
    await session.defaultSession.cookies.set({
      url: 'https://example.com/',
      name: 'sid',
      value: 'v',
    });
    expect(calls.setCookie).toEqual([
      { name: 'sid', value: 'v', domain: 'example.com', path: '/', secure: false, httpOnly: false },
    ]);
  });

  test('set without a url rejects with InvalidArgumentError, backend untouched', async () => {
    const calls = fakeBackend();
    const malformed = {} as unknown as Parameters<typeof session.defaultSession.cookies.set>[0];
    expect(await settled(session.defaultSession.cookies.set(malformed))).toThrow(
      'cookies.set requires a url',
    );
    expect(calls.setCookie).toEqual([]);
  });

  test('set with an unparsable url rejects with InvalidArgumentError', async () => {
    fakeBackend();
    expect(
      await settled(session.defaultSession.cookies.set({ url: 'not a url', name: 'a' })),
    ).toThrow(InvalidArgumentError);
  });

  test('remove passes url and name through to the backend', async () => {
    const calls = fakeBackend();
    await session.defaultSession.cookies.remove('https://example.com/', 'sid');
    expect(calls.removeCookie).toEqual([['https://example.com/', 'sid']]);
  });

  test('remove without url or name rejects with InvalidArgumentError', async () => {
    const calls = fakeBackend();
    expect(await settled(session.defaultSession.cookies.remove('', 'sid'))).toThrow(
      InvalidArgumentError,
    );
    expect(
      await settled(session.defaultSession.cookies.remove('https://example.com/', '')),
    ).toThrow(InvalidArgumentError);
    expect(calls.removeCookie).toEqual([]);
  });

  test('a backend rejection propagates to the caller', async () => {
    fakeBackend({
      getCookies: () => Promise.reject(new UnsupportedPlatformError('nope')),
    });
    expect(await settled(session.defaultSession.cookies.get())).toThrow(UnsupportedPlatformError);
  });
});

describe('session preload scripts', () => {
  test("registers frame preloads by id, as Electron's registerPreloadScript does", () => {
    const ses = new Session();
    const id = ses.registerPreloadScript({ type: 'frame', filePath: '/app/log-preload.js' });
    expect(ses.registerPreloadScript({ type: 'frame', id: 'mine', filePath: '/app/b.js' })).toBe(
      'mine',
    );
    expect(ses.getPreloadScripts()).toEqual([
      { type: 'frame', id, filePath: '/app/log-preload.js' },
      { type: 'frame', id: 'mine', filePath: '/app/b.js' },
    ]);
    expect(() =>
      ses.registerPreloadScript({ type: 'frame', id: 'mine', filePath: '/x.js' }),
    ).toThrow(InvalidArgumentError);
    expect(() => ses.registerPreloadScript({ type: 'frame', filePath: 'relative.js' })).toThrow(
      InvalidArgumentError,
    );
    ses.unregisterPreloadScript(id);
    expect(ses.getPreloadScripts().map((script) => script.id)).toEqual(['mine']);
  });

  test('keeps the older setPreloads list that libraries still call', () => {
    const ses = new Session();
    ses.setPreloads(['/app/a.js']);
    ses.setPreloads([...ses.getPreloads(), '/app/b.js']);
    expect(ses.getPreloads()).toEqual(['/app/a.js', '/app/b.js']);
  });
});
