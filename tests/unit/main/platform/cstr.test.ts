import { describe, expect, test } from 'bun:test';
import { cstr } from '../../../../src/main/platform/cstr';

describe('cstr', () => {
  test('encodes UTF-8 and appends the NUL a C string needs', () => {
    expect(Array.from(cstr(''))).toEqual([0]);
    expect(Array.from(cstr('alloc'))).toEqual([97, 108, 108, 111, 99, 0]);
    expect(Array.from(cstr('café'))).toEqual([99, 97, 102, 195, 169, 0]);
  });
});
