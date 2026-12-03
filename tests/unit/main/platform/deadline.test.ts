import { describe, expect, test } from 'bun:test';
import { bounded } from '../../../../src/main/platform/deadline';

describe('bounded', () => {
  test('rejects with the label once the deadline passes', async () => {
    await expect(bounded('cookies.get', 5, () => undefined)).rejects.toThrow(
      'cookies.get timed out after 5ms',
    );
  });

  test('a starter that throws rejects instead of throwing', async () => {
    const started = bounded('printToPDF', 1_000, () => {
      throw new Error('no view');
    });
    await expect(started).rejects.toThrow('no view');
  });
});
