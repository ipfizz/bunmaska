/**
 * Runs the unit tier with coverage and fails when a src folder's line or function coverage falls
 * under its floor (X3-10). Bun's coverageThreshold holds every file to it alone (measured on 1.4.5),
 * so the per-folder floors live here. Usage: `bun scripts/check-coverage.ts`; writes coverage/.
 */
import { readFileSync } from 'node:fs';

type Floor = { readonly lines: number; readonly functions: number };

/** `[found, hit]` per kind, summed over a folder's files. */
export type Totals = {
  readonly lines: readonly [number, number];
  readonly functions: readonly [number, number];
};

/**
 * Percent floors a few points under the unit tier's coverage on every CI host; raise one when its
 * folder gains tests, never lower it to pass. A file counts toward its deepest listed folder.
 */
export const FLOORS: Readonly<Record<string, Floor>> = {
  'src/cli': { lines: 82, functions: 85 },
  'src/common': { lines: 95, functions: 95 },
  'src/main': { lines: 95, functions: 93 },
  'src/main/api': { lines: 91, functions: 88 },
  'src/main/engine': { lines: 95, functions: 97 },
  'src/main/ipc': { lines: 95, functions: 97 },
  'src/main/platform': { lines: 85, functions: 71 },
  'src/main/platform/cef': { lines: 44, functions: 45 },
  'src/main/platform/linux': { lines: 31, functions: 26 },
  'src/main/platform/macos': { lines: 27, functions: 8 },
  'src/main/platform/windows': { lines: 42, functions: 29 },
  'src/renderer': { lines: 96, functions: 97 },
};

/** Sums lcov's LF/LH and FNF/FNH per folder over the repo's own `src/` files. */
export const sumByFolder = (lcov: string, folders: readonly string[]): Map<string, Totals> => {
  const deepestFirst = [...folders].sort((a, b) => b.length - a.length);
  const sums = new Map<string, Record<string, number>>();
  let current: Record<string, number> | undefined;
  for (const line of lcov.split('\n')) {
    const at = line.indexOf(':');
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (key === 'SF') {
      const file = value.replaceAll('\\', '/');
      const folder = deepestFirst.find((dir) => file.startsWith(`${dir}/`));
      current = folder === undefined ? undefined : sums.get(folder);
      if (folder !== undefined && current === undefined) {
        current = { LF: 0, LH: 0, FNF: 0, FNH: 0 };
        sums.set(folder, current);
      }
    } else if (current !== undefined && key in current) {
      current[key] = (current[key] ?? 0) + Number(value);
    }
  }
  return new Map(
    [...sums].map(([folder, sum]) => [
      folder,
      { lines: [sum['LF'] ?? 0, sum['LH'] ?? 0], functions: [sum['FNF'] ?? 0, sum['FNH'] ?? 0] },
    ]),
  );
};

const percent = ([found, hit]: readonly [number, number]): number =>
  found === 0 ? 100 : (100 * hit) / found;

/** Why the folders break their floors; empty when every floor holds. */
export const coverageProblems = (
  totals: ReadonlyMap<string, Totals>,
  floors: Readonly<Record<string, Floor>>,
): string[] =>
  Object.entries(floors).flatMap(([folder, floor]) => {
    const folderTotals = totals.get(folder);
    if (folderTotals === undefined) {
      return [`${folder}: no unit test loaded any of its files - did its tests vanish?`];
    }
    return (['lines', 'functions'] as const).flatMap((kind) => {
      const got = percent(folderTotals[kind]);
      return got < floor[kind]
        ? [`${folder}: ${kind} ${got.toFixed(2)}% is under its ${floor[kind]}% floor`]
        : [];
    });
  });

if (import.meta.main) {
  const proc = Bun.spawnSync(
    [
      process.execPath,
      'test',
      '--timeout',
      '30000',
      '--coverage',
      '--coverage-reporter=lcov',
      '--coverage-dir=coverage',
      'tests/unit',
    ],
    { stdout: 'inherit', stderr: 'inherit' },
  );
  if (proc.exitCode !== 0) {
    process.stdout.write(`COVERAGE FAILED: the unit tier exited ${proc.exitCode}\n`);
    process.exit(1);
  }
  const totals = sumByFolder(readFileSync('coverage/lcov.info', 'utf8'), Object.keys(FLOORS));
  for (const [folder, floor] of Object.entries(FLOORS)) {
    const got = totals.get(folder);
    const shown =
      got === undefined
        ? 'no files'
        : `lines ${percent(got.lines).toFixed(2)}%, functions ${percent(got.functions).toFixed(2)}%`;
    process.stdout.write(
      `coverage ${folder}: ${shown} (floors ${floor.lines}/${floor.functions})\n`,
    );
  }
  const problems = coverageProblems(totals, FLOORS);
  if (problems.length > 0) {
    process.stdout.write(`COVERAGE FAILED:\n  - ${problems.join('\n  - ')}\n`);
    process.exit(1);
  }
  process.stdout.write('coverage OK\n');
}
