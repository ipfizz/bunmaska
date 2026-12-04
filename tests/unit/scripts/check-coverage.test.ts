import { describe, expect, test } from 'bun:test';
import { coverageProblems, sumByFolder } from '../../../scripts/check-coverage';

const record = (file: string, lines: [number, number], functions: [number, number]): string =>
  [
    `SF:${file}`,
    `FNF:${functions[0]}`,
    `FNH:${functions[1]}`,
    `LF:${lines[0]}`,
    `LH:${lines[1]}`,
    'end_of_record',
  ].join('\n');

describe('sumByFolder', () => {
  test('a file counts toward the deepest listed folder holding it, never a shallower one', () => {
    const lcov = [
      record('src/main/api/app.ts', [10, 9], [2, 2]),
      record('src/main/bootstrap.ts', [4, 2], [1, 0]),
      record('src\\main\\api\\menu.ts', [10, 5], [2, 1]),
    ].join('\n');
    const totals = sumByFolder(lcov, ['src/main', 'src/main/api']);
    expect(totals.get('src/main/api')).toEqual({ lines: [20, 14], functions: [4, 3] });
    expect(totals.get('src/main')).toEqual({ lines: [4, 2], functions: [1, 0] });
  });

  test("ignores files outside the repo's src/: helpers, and scaffolds tests load from temp", () => {
    const lcov = [
      record('tests/helpers/fake-native-app.ts', [10, 0], [1, 0]),
      record('../../../../var/folders/T/bunmaska-init-x/demo-app/src/main.ts', [3, 0], [0, 0]),
      record('src/common/errors.ts', [8, 8], [1, 1]),
    ].join('\n');
    expect([...sumByFolder(lcov, ['src', 'src/common']).entries()]).toEqual([
      ['src/common', { lines: [8, 8], functions: [1, 1] }],
    ]);
  });
});

describe('coverageProblems', () => {
  const floors = { 'src/cli': { lines: 80, functions: 90 } };

  test('a folder under either floor is a problem, one at both floors is not', () => {
    const at = new Map([['src/cli', { lines: [100, 80], functions: [10, 9] }]] as const);
    expect(coverageProblems(at, floors)).toEqual([]);
    const under = new Map([['src/cli', { lines: [100, 79], functions: [10, 9] }]] as const);
    expect(coverageProblems(under, floors)).toHaveLength(1);
  });

  test('a folder no test loaded at all is a problem, not a pass', () => {
    expect(coverageProblems(new Map(), floors).join(' ')).toContain('src/cli');
  });
});
