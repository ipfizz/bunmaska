import { describe, expect, test } from 'bun:test';
import { mergeDisabledFeatures } from '../../../../../src/main/platform/cef/cef-switches';

describe('mergeDisabledFeatures', () => {
  test('keeps the features CEF disabled, since a second disable-features value replaces them', () => {
    const merged = mergeDisabledFeatures('GlicActorUi,LensOverlay').split(',');
    expect(merged.slice(0, 2)).toEqual(['GlicActorUi', 'LensOverlay']);
    expect(merged).toContain('AimEnabled');
  });

  test('lists each feature once and never starts with an empty entry', () => {
    const merged = mergeDisabledFeatures('');
    expect(merged.startsWith(',')).toBe(false);
    expect(mergeDisabledFeatures(merged)).toBe(merged);
  });
});
