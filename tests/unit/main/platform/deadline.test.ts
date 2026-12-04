import { describe, expect, test } from 'bun:test';
import { bounded } from '../../../../src/main/platform/deadline';
import { settled } from '../../../helpers/settled';

describe('bounded', () => {
  test('rejects with the label once the deadline passes', async () => {
    expect(await settled(bounded('cookies.get', 5, () => undefined))).toThrow(
      'cookies.get timed out after 5ms',
    );
  });

  test('a starter that throws rejects instead of throwing', async () => {
    const started = bounded('printToPDF', 1_000, () => {
      throw new Error('no view');
    });
    expect(await settled(started)).toThrow('no view');
  });
});
