import { describe, expect, test } from 'bun:test';
import {
  budgetProblems,
  countJunitFiles,
  LEGS,
  parseCounts,
} from '../../../scripts/check-test-budget';

describe('parseCounts', () => {
  test('reads the final summary, not count-like lines a test printed earlier', () => {
    const stderr = [
      'bun test v1.4.2',
      ' 3 pass',
      'retrying: 0 failures so far',
      '',
      ' 1623 pass',
      ' 76 skip',
      ' 0 fail',
      'Ran 1699 tests across 237 files.',
    ].join('\n');
    expect(parseCounts(stderr)).toEqual({ pass: 1623, skip: 76, fail: 0 });
  });

  test('treats the skip line bun omits at zero as zero skips', () => {
    expect(parseCounts(' 5 pass\n 0 fail\n')).toEqual({ pass: 5, skip: 0, fail: 0 });
  });
});

describe('countJunitFiles', () => {
  test('counts each file once, with nested describe suites and skip-only files', () => {
    // Bun 1.4.5's shape; a file whose tests sit behind a false platform `if` gets no suite.
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="4" assertions="1" failures="0" skipped="2" time="0.04">
  <testsuite name="a.test.ts" file="a.test.ts" tests="2" assertions="1" failures="0" skipped="1">
    <testsuite name="group" file="a.test.ts" line="2" tests="2" assertions="1" failures="0">
      <testcase name="one" classname="group" time="0.0004" file="a.test.ts" line="3" />
      <testcase name="two" classname="group" time="0" file="a.test.ts" line="4"><skipped /></testcase>
    </testsuite>
  </testsuite>
  <testsuite name="c.test.ts" file="c.test.ts" tests="1" assertions="0" failures="0" skipped="1">
    <testcase name="skipped only" classname="" time="0" file="c.test.ts" line="2"><skipped /></testcase>
  </testsuite>
</testsuites>`;
    expect(countJunitFiles(xml)).toBe(2);
    expect(countJunitFiles('')).toBe(0);
  });
});

describe('budgetProblems', () => {
  const darwin = LEGS['darwin'];
  if (darwin === undefined) {
    throw new Error('no darwin leg');
  }
  const holding = { pass: darwin.minPass, skip: darwin.maxSkip, fail: 0, files: darwin.minFiles };

  test('a green run whose integration tier vanished fails the darwin budget', () => {
    expect(budgetProblems(darwin, holding, 0)).toEqual([]);
    // The unit tier alone passed 1414 on macOS: a lost integration tier must not pass.
    expect(budgetProblems(darwin, { ...holding, pass: 1414, skip: 4 }, 0)).toHaveLength(1);
  });

  test('a suite whose platform gate stops matching fails though pass and skip still hold', () => {
    const problems = budgetProblems(darwin, { ...holding, files: darwin.minFiles - 1 }, 0);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('registered');
  });

  test('an unparseable summary fails even when the run exited 0', () => {
    const problems = budgetProblems(
      { minPass: 0, maxSkip: 0, minFiles: 0 },
      { pass: Number.NaN, skip: 0, fail: Number.NaN, files: 0 },
      0,
    );
    expect(problems.join(' ')).toContain('could not parse');
  });
});
