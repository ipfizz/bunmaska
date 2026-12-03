import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { nsString, nsStringToString } from '../../../src/main/platform/macos/cocoa-foundation';
import {
  msgSendPtr,
  msgSendPtrPtr,
  msgSendReturnsI64,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { nsDataFromBytes } from '../../../src/main/platform/macos/cocoa-native-image';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { defineObjcClass } from '../../../src/main/platform/macos/cocoa-runtime-class';
import {
  createUrlSchemeHandler,
  handleStartTask,
  handleStopTask,
} from '../../../src/main/platform/macos/cocoa-url-scheme-handler';
import type { Handle } from '../../../src/main/platform/macos/objc';
import type {
  BuiltProtocolResponse,
  NativeProtocolRequest,
} from '../../../src/main/platform/native';

type TaskLog = {
  request: Handle;
  response: Handle;
  dataLength: bigint;
  finished: number;
  failed: number;
};

const log: TaskLog = { request: 0n, response: 0n, dataLength: -1n, finished: 0, failed: 0 };
let taskClass: Handle | undefined;

/** A stand-in `WKURLSchemeTask` that records what the handler drives it through. */
const fakeTask = (url: string): Handle => {
  const rt = cocoa();
  const retain = (h: Handle): Handle => rt.msgSend(h, rt.selectors.get('retain'));
  taskClass ??= defineObjcClass('BunmaskaTestSchemeTask', 'NSObject', [
    {
      selector: 'request',
      typeEncoding: '@@:',
      args: [],
      returns: 'object',
      impl: () => log.request,
    },
    {
      selector: 'didReceiveResponse:',
      typeEncoding: 'v@:@',
      args: ['object'],
      impl: (_self, _cmd, response) => {
        // WebKit keeps the response it is handed, so retain it the same way.
        log.response = retain(response);
      },
    },
    {
      selector: 'didReceiveData:',
      typeEncoding: 'v@:@',
      args: ['object'],
      impl: (_self, _cmd, data) => {
        log.dataLength = msgSendReturnsI64(data, rt.selectors.get('length'));
      },
    },
    {
      selector: 'didFinish',
      typeEncoding: 'v@:',
      args: [],
      impl: () => {
        log.finished += 1;
      },
    },
    {
      selector: 'didFailWithError:',
      typeEncoding: 'v@:@',
      args: ['object'],
      impl: () => {
        log.failed += 1;
      },
    },
  ]);
  const nsUrl = msgSendPtr(
    rt.classes.get('NSURL'),
    rt.selectors.get('URLWithString:'),
    nsString(url),
  );
  log.request = retain(
    msgSendPtr(rt.classes.get('NSURLRequest'), rt.selectors.get('requestWithURL:'), nsUrl),
  );
  log.response = 0n;
  log.dataLength = -1n;
  log.finished = 0;
  log.failed = 0;
  return rt.msgSend(rt.msgSend(taskClass, rt.selectors.get('alloc')), rt.selectors.get('init'));
};

/** The answer a backend gets for `bytes` served as `contentType`. */
const answer = (
  bytes: Uint8Array,
  contentType: string,
  extra: Partial<BuiltProtocolResponse> = {},
): BuiltProtocolResponse => ({
  status: 200,
  headers: { 'content-type': contentType },
  bytes,
  mimeType: contentType,
  ...extra,
});

/** Bun.sleep(0) resolves before a pending setTimeout(0); this lets the answer settle. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const serve = async (
  built: BuiltProtocolResponse | undefined,
): Promise<NativeProtocolRequest[]> => {
  const seen: NativeProtocolRequest[] = [];
  handleStartTask(fakeTask('app://host/index.html'), async (request) => {
    seen.push(request);
    return built;
  });
  await settled();
  return seen;
};

const responseString = (selector: string): string =>
  nsStringToString(cocoa().msgSend(log.response, cocoa().selectors.get(selector)));

if (currentPlatform() === 'macos') {
  describe('BunmaskaURLSchemeHandler task serving', () => {
    test('serves the dispatched body with its MIME type and length, then finishes', async () => {
      const bytes = new TextEncoder().encode('<h1>hi</h1>');
      const seen = await serve(answer(bytes, 'text/html'));
      expect(seen).toEqual([{ url: 'app://host/index.html', method: 'GET', headers: {} }]);
      expect(responseString('MIMEType')).toBe('text/html');
      const responseUrl = cocoa().msgSend(log.response, cocoa().selectors.get('URL'));
      expect(
        nsStringToString(cocoa().msgSend(responseUrl, cocoa().selectors.get('absoluteString'))),
      ).toBe('app://host/index.html');
      expect(msgSendReturnsI64(log.response, cocoa().selectors.get('expectedContentLength'))).toBe(
        BigInt(bytes.length),
      );
      expect(log.dataLength).toBe(BigInt(bytes.length));
      expect([log.finished, log.failed]).toEqual([1, 0]);
    });

    test("an Electron Response's status code and headers reach WebKit", async () => {
      await serve(
        answer(new TextEncoder().encode('gone'), 'text/plain', {
          status: 404,
          headers: { 'content-type': 'text/plain', 'access-control-allow-origin': '*' },
        }),
      );
      const rt = cocoa();
      expect(msgSendReturnsI64(log.response, rt.selectors.get('statusCode'))).toBe(404n);
      expect(responseString('MIMEType')).toBe('text/plain');
      const cors = msgSendPtr(
        log.response,
        rt.selectors.get('valueForHTTPHeaderField:'),
        nsString('Access-Control-Allow-Origin'),
      );
      expect(nsStringToString(cors)).toBe('*');
    });

    test('a charset parameter becomes the text encoding, not part of the MIME type', async () => {
      await serve(answer(new Uint8Array([65]), 'text/html; charset=Shift_JIS'));
      expect(responseString('MIMEType')).toBe('text/html');
      expect(responseString('textEncodingName').toLowerCase()).toBe('shift_jis');
    });

    test('the handler does not keep its own reference to the response', async () => {
      await serve(answer(new Uint8Array([1, 2, 3]), 'application/octet-stream'));
      // Only the fake task's retain is left; a leaked +1 from alloc/init would make this 2.
      expect(msgSendReturnsI64(log.response, cocoa().selectors.get('retainCount'))).toBe(1n);
    });

    test('a declined request fails the task', async () => {
      await serve(undefined);
      expect([log.finished, log.failed]).toEqual([0, 1]);
    });

    test("the handler sees the request's method, headers and body", async () => {
      const rt = cocoa();
      const task = fakeTask('app://host/api');
      const request = msgSendPtr(
        rt.classes.get('NSMutableURLRequest'),
        rt.selectors.get('requestWithURL:'),
        msgSendPtr(
          rt.classes.get('NSURL'),
          rt.selectors.get('URLWithString:'),
          nsString('app://host/api'),
        ),
      );
      msgSendPtr(request, rt.selectors.get('setHTTPMethod:'), nsString('POST'));
      msgSendPtrPtr(
        request,
        rt.selectors.get('setValue:forHTTPHeaderField:'),
        nsString('t1'),
        nsString('X-Token'),
      );
      msgSendPtr(
        request,
        rt.selectors.get('setHTTPBody:'),
        nsDataFromBytes(new Uint8Array([7, 8])),
      );
      log.request = rt.msgSend(request, rt.selectors.get('retain'));
      const seen: NativeProtocolRequest[] = [];
      handleStartTask(task, async (sent) => {
        seen.push(sent);
        return undefined;
      });
      await settled();
      expect(seen[0]).toMatchObject({ method: 'POST', headers: { 'X-Token': 't1' } });
      expect(Array.from(seen[0]?.body ?? [])).toEqual([7, 8]);
    });

    test('a task WebKit stopped before the answer arrived is never answered', async () => {
      const task = fakeTask('app://host/slow');
      let answerNow: (built: BuiltProtocolResponse | undefined) => void = () => undefined;
      handleStartTask(task, () => new Promise((resolve) => (answerNow = resolve)));
      handleStopTask(task);
      answerNow(answer(new Uint8Array([1]), 'text/plain'));
      await settled();
      expect([log.finished, log.failed]).toEqual([0, 0]);
    });
  });

  describe('createUrlSchemeHandler', () => {
    test('every window shares one handler instance instead of leaking one each', () => {
      const decline = async () => undefined;
      expect(createUrlSchemeHandler(decline).handle).toBe(createUrlSchemeHandler(decline).handle);
    });
  });
}
