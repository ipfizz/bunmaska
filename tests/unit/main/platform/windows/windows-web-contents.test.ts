import type { Pointer } from 'bun:ffi';
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { type LogRecord, resetLogger, setLogSink } from '../../../../../src/common/logger';
import { IPC_HANDLER_NAME } from '../../../../../src/common/wire-names';
import { DOM_READY_HANDLER_NAME } from '../../../../../src/main/platform/dom-ready';
import type { NativeProtocol, NativeWindow } from '../../../../../src/main/platform/native';
import { WindowsWebContents } from '../../../../../src/main/platform/windows/windows-web-contents';
import { WindowsWebView } from '../../../../../src/main/platform/windows/windows-webkit-view';

/** A WindowsWebContents over a stub view (the real one needs WinCairo). */
const createContents = (frame?: boolean, protocol?: NativeProtocol) => {
  const evaluated: string[] = [];
  const page = 0x5000 as unknown as Pointer;
  // An engine without WKPageCallAsyncJavaScript: executeJavaScript takes the page-world channel.
  const stubView = {
    evaluateJavaScript: (code: string) => evaluated.push(code),
    page: () => page,
    nativeEvaluation: () => undefined,
  };
  const create = spyOn(WindowsWebView, 'create').mockImplementation(
    () => stubView as unknown as WindowsWebView,
  );
  const contents = new WindowsWebContents(0n, 800, 600, undefined, frame, protocol);
  const options = create.mock.calls.at(-1)?.[0];
  if (options === undefined) {
    throw new Error('WindowsWebView.create was not called');
  }
  return { contents, options, evaluated, page };
};

const collectWarnings = (): string[] => {
  const warnings: string[] = [];
  setLogSink((record: LogRecord) => {
    if (record.level === 'warn') {
      warnings.push(record.message);
    }
  });
  return warnings;
};

afterEach(() => {
  mock.restore();
  resetLogger();
});

describe('WindowsWebContents', () => {
  test("window.open builds its popup from WebKit's configuration and hands back that page", () => {
    const { contents, options } = createContents();
    const popup = createContents();
    const configurations: Pointer[] = [];
    contents.setPopupWindowFactory((_options, configuration) => {
      configurations.push(configuration);
      return { window: {} as NativeWindow, contents: popup.contents };
    });
    const configuration = 0x1000 as unknown as Pointer;
    contents.onWindowOpen((request) =>
      request.createWindow?.({ width: 400, height: 300, title: '', show: false }),
    );
    expect(options.onCreateNewPage?.(configuration, 'https://popup.test/')).toBe(popup.page);
    expect(configurations).toEqual([configuration]);
    contents.onWindowOpen(() => undefined);
    expect(options.onCreateNewPage?.(configuration, 'https://popup.test/')).toBeNull();
  });

  test('openDevTools warns that no inspector opens', () => {
    const warnings = collectWarnings();
    const { contents } = createContents();
    contents.openDevTools();
    expect(warnings).toEqual([expect.stringContaining('openDevTools')]);
  });

  test('warns when protocol.handle schemes are registered, since none are served', () => {
    const warnings = collectWarnings();
    createContents(undefined, { schemes: ['myapp'], dispatch: async () => undefined });
    expect(warnings).toEqual([expect.stringContaining('myapp')]);
  });

  test('does not warn about schemes when none are registered', () => {
    const warnings = collectWarnings();
    createContents();
    expect(warnings).toEqual([]);
  });

  test('exec results settle only by the unguessable execId the wrapper posts', async () => {
    const { contents, options, evaluated } = createContents();
    const exec = options.messageHandlers.find((handler) => handler.name === 'bunmaskaExec');
    const pending = contents.executeJavaScript('1 + 1');
    await Bun.sleep(0);
    const execId = Number(/execId: (\d+)/.exec(evaluated.at(-1) ?? '')?.[1]);
    for (const body of ['null', '1', JSON.stringify({ execId: 1, outcome: '{"v":"forged"}' })]) {
      expect(() => exec?.onMessage(body)).not.toThrow();
    }
    exec?.onMessage(JSON.stringify({ execId, outcome: '{"v":2}' }));
    expect(await pending).toBe(2);
  });

  test("a send before the page's bridge runs is held until the page's first message", () => {
    const { contents, options, evaluated } = createContents();
    const ipc = options.messageHandlers.find((handler) => handler.name === IPC_HANDLER_NAME);
    contents.sendEnvelopeToRenderer('{"kind":"send","channel":"early","args":[]}');
    expect(evaluated.filter((code) => code.includes('early'))).toHaveLength(0);
    ipc?.onMessage('{"kind":"send","channel":"hello","args":[]}');
    contents.sendEnvelopeToRenderer('{"kind":"send","channel":"later","args":[]}');
    const sent = evaluated.flatMap((code) => ['early', 'later'].filter((ch) => code.includes(ch)));
    expect(sent).toEqual(['early', 'later']);
  });

  test('a held send goes out when the page reports dom-ready', () => {
    const { contents, options, evaluated } = createContents();
    const domReady = options.messageHandlers.find((h) => h.name === DOM_READY_HANDLER_NAME);
    contents.sendEnvelopeToRenderer('{"kind":"send","channel":"early","args":[]}');
    domReady?.onMessage('');
    expect(evaluated.filter((code) => code.includes('early'))).toHaveLength(1);
  });

  test('only a frameless window gets the title-bar controls, as Electron ignores them framed', () => {
    const hasControls = (frame?: boolean): boolean => {
      const { options } = createContents(frame);
      mock.restore();
      return options.userScripts.some((source) => source.includes('--app-region'));
    };
    expect(hasControls(undefined)).toBe(false);
    expect(hasControls(true)).toBe(false);
    expect(hasControls(false)).toBe(true);
  });
});
