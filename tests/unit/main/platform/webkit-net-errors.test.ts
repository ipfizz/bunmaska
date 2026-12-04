import { describe, expect, test } from 'bun:test';
import { netErrorOf } from '../../../../src/main/platform/webkit-net-errors';

const ERR_ABORTED = -3;

describe('netErrorOf', () => {
  test("every engine's cancelled load is ERR_ABORTED, which a load promise ignores", () => {
    expect([
      netErrorOf('NSURLErrorDomain', -999),
      netErrorOf('WebKitErrorDomain', 102),
      netErrorOf('WebKitNetworkError', 302),
      netErrorOf('WebKitPolicyError', 102),
      netErrorOf('g-io-error-quark', 19),
    ]).toEqual([ERR_ABORTED, ERR_ABORTED, ERR_ABORTED, ERR_ABORTED, ERR_ABORTED]);
  });

  test('a code is read in its own domain: the same number means another error elsewhere', () => {
    expect(netErrorOf('g-resolver-error-quark', 0)).toBe(-105);
    expect(netErrorOf('g-io-error-quark', 39)).toBe(-102);
    expect(netErrorOf('NSURLErrorDomain', -1004)).toBe(-102);
    expect(netErrorOf('g-io-error-quark', 0)).toBe(0);
  });

  test("a domain the table does not know still maps WebKit's own codes", () => {
    expect(netErrorOf('', 302)).toBe(ERR_ABORTED);
    expect(netErrorOf('SomeOtherDomain', 303)).toBe(-6);
  });

  test('an unknown code passes through unchanged', () => {
    expect(netErrorOf('NSURLErrorDomain', -1234)).toBe(-1234);
    expect(netErrorOf('WebKitNetworkError', 399)).toBe(399);
  });
});
