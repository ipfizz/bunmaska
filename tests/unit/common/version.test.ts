import { describe, expect, test } from 'bun:test';
import { BUN_FLOOR, BUNMASKA_VERSION, bunVersionProblem } from '../../../src/common/version';

describe('BUNMASKA_VERSION', () => {
  test('is shaped like semver', () => {
    expect(BUNMASKA_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/);
  });
});

describe('bunVersionProblem', () => {
  test('refuses a Bun below the floor and accepts the floor, later ones and canaries', () => {
    // A semver range would refuse a canary build: Bun stamps them as prereleases.
    expect(bunVersionProblem('1.3.14')).toContain(`needs Bun ${BUN_FLOOR} or newer`);
    expect(bunVersionProblem(BUN_FLOOR)).toBeUndefined();
    expect(bunVersionProblem('1.5.0')).toBeUndefined();
    expect(bunVersionProblem('1.5.0-canary.20270101+abc')).toBeUndefined();
  });
});
