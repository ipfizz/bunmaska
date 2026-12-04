import { describe, expect, test } from 'bun:test';
import {
  explorerSelectArgs,
  externalHandlerArgument,
} from '../../../../../src/main/platform/windows/windows-shell';

describe('explorerSelectArgs', () => {
  test('quotes an absolute path into one /select argument', () => {
    expect(explorerSelectArgs('C:\\Users\\ip\\My File.txt')).toBe(
      '/select,"C:\\Users\\ip\\My File.txt"',
    );
  });

  test('refuses a path that could break out of the quoted argument', () => {
    expect(explorerSelectArgs('C:\\a" /root,"C:\\evil')).toBeUndefined();
  });

  test('refuses a relative path, which explorer would resolve against its own cwd', () => {
    expect(explorerSelectArgs('notes.txt')).toBeUndefined();
  });
});

describe('externalHandlerArgument', () => {
  test("quotes the url and escapes a quote or space that would add the handler's arguments", () => {
    expect(externalHandlerArgument('vulnapp:x" --gpu-launcher="calc" "y')).toBe(
      '"vulnapp:x%22%20--gpu-launcher=%22calc%22%20%22y"',
    );
  });

  test("keeps Chromium's safe set and existing escapes, and escapes the rest as UTF-8", () => {
    const kept = "https://a.example/p;q?x=1&y=%20+$,@#f[0]!'()*-._~";
    expect(externalHandlerArgument(kept)).toBe(`"${kept}"`);
    expect(externalHandlerArgument('mailto:a?s=<|>\\^`{}%zz\u00e9\u0001')).toBe(
      '"mailto:a?s=%3C%7C%3E%5C%5E%60%7B%7D%25zz%C3%A9%01"',
    );
  });
});
