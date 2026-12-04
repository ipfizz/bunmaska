/**
 * Runs `bun test` for each leg and fails on a failing test or on pass/skip counts
 * outside the leg's budget, so a suite that silently stops registering fails CI.
 * Rules: CONTRIBUTING, "The budget gate". Usage: `bun scripts/check-test-budget.ts [leg...]`.
 */
import { platform } from 'node:os';

type Leg = {
  readonly minPass: number;
  readonly maxSkip: number;
  readonly paths?: readonly string[];
  readonly timeoutMs?: number;
  /** Each path in a `bun test` of its own: CEF initializes once per process (D048). */
  readonly processPerPath?: boolean;
};

type Counts = { readonly pass: number; readonly skip: number; readonly fail: number };

/**
 * Host legs by `os.platform()`: the full suite on darwin and linux; on Windows the unit tier and its
 * own integration suites on the hosted engine (the rest is not path-portable). Then CI-only legs.
 * ponytail: counts only; a per-OS file floor would catch a few files vanishing in the headroom.
 */
export const LEGS: Readonly<Record<string, Leg>> = {
  darwin: { minPass: 1733, maxSkip: 205 }, // skips the suites macos-cross runs
  linux: { minPass: 1572, maxSkip: 231 },
  'windows-unit': { minPass: 2120, maxSkip: 32, paths: ['tests/unit'] },
  // Without BUNMASKA_TEST_ENGINE_ID naming an installed engine, the engine suites skip past maxSkip.
  'windows-integration': {
    minPass: 117,
    maxSkip: 3,
    paths: ['tests/integration/windows', 'tests/integration/single-instance-backend.test.ts'],
    timeoutMs: 60000,
  },
  // CI's e2e job: the builds that download another OS's Bun runtime (BUNMASKA_TEST_CROSS_BUILD=1).
  'macos-cross': {
    minPass: 10,
    maxSkip: 0,
    paths: [
      'tests/integration/cli-build-linux.test.ts',
      'tests/integration/macos/cli-build-windows-cross.test.ts',
    ],
    timeoutMs: 120000,
  },
  // CI's blink job: the API-level e2e suites on the Blink engine BUNMASKA_TEST_ENGINE_ID pins
  // (cocoa-frameless-window's drag test needs CI=true: it takes the foreground).
  'macos-blink': {
    minPass: 32,
    maxSkip: 0,
    paths: [
      'navigation-e2e',
      'window-open-e2e',
      'ipc-e2e',
      'context-bridge-e2e',
      'execute-javascript-e2e',
      'file-url-e2e',
      'preload-e2e',
      'isolation-e2e',
      'split-eval-e2e',
      'electron-preload-e2e',
      'protocol-e2e',
      'cocoa-frameless-window',
    ].map((suite) => `tests/integration/macos/${suite}.test.ts`),
    timeoutMs: 60000,
    processPerPath: true,
  },
};

/** The legs `bun run validate` checks on each host: what CI's validate job runs there. */
export const HOST_LEGS: Readonly<Record<string, readonly string[]>> = {
  darwin: ['darwin'],
  linux: ['linux'],
  win32: ['windows-unit', 'windows-integration'],
};

/** Read bun's summary from its stderr; the last summary line wins, and bun omits `skip` at zero. */
export const parseCounts = (stderr: string): Counts => {
  const count = (label: string, missing: number): number => {
    const last = [...stderr.matchAll(new RegExp(`^\\s*(\\d+) ${label}\\s*$`, 'gm'))].at(-1)?.[1];
    return last === undefined ? missing : Number(last);
  };
  return {
    pass: count('pass', Number.NaN),
    skip: count('skip', 0),
    fail: count('fail', Number.NaN),
  };
};

/** Why a run breaks `leg`'s budget; empty when it holds. */
export const budgetProblems = (leg: Leg, counts: Counts, exitCode: number | null): string[] => {
  const { pass, skip, fail } = counts;
  const problems: string[] = [];
  if (exitCode !== 0) problems.push(`the test run exited ${exitCode}`);
  if (Number.isNaN(pass) || Number.isNaN(fail)) {
    problems.push('could not parse the pass/fail counts from the test output');
  }
  if (fail > 0) problems.push(`${fail} test(s) failed`);
  if (pass < leg.minPass) {
    problems.push(`only ${pass} tests passed (< ${leg.minPass}) - did a suite stop registering?`);
  }
  if (skip > leg.maxSkip) {
    problems.push(`${skip} tests skipped (> ${leg.maxSkip}) - did a suite get gated off?`);
  }
  return problems;
};

/** One `bun test` run, its output streamed through, and the summary it ended with. */
const runTests = async (
  timeout: string,
  paths: readonly string[],
): Promise<{ counts: Counts; exitCode: number | null }> => {
  const proc = Bun.spawn([process.execPath, 'test', '--timeout', timeout, ...paths], {
    stdout: 'inherit',
    stderr: 'pipe',
  });
  // Streamed, not buffered: a CI timeout on a hung test must still show how far the run got.
  let stderr = '';
  const decoder = new TextDecoder();
  for await (const chunk of proc.stderr) {
    process.stderr.write(chunk);
    stderr += decoder.decode(chunk, { stream: true });
  }
  const exitCode = await proc.exited;
  return { counts: parseCounts(stderr), exitCode };
};

/** Runs one leg's tests and reports what breaks its budget. */
const runLeg = async (name: string, leg: Leg): Promise<string[]> => {
  const timeout = String(leg.timeoutMs ?? 30000);
  const paths = leg.paths ?? [];
  let counts: Counts = { pass: 0, skip: 0, fail: 0 };
  let exitCode: number | null = 0;
  for (const batch of leg.processPerPath === true ? paths.map((path) => [path]) : [paths]) {
    const run = await runTests(timeout, batch);
    counts = {
      pass: counts.pass + run.counts.pass,
      skip: counts.skip + run.counts.skip,
      fail: counts.fail + run.counts.fail,
    };
    exitCode = exitCode === 0 ? run.exitCode : exitCode;
  }
  process.stdout.write(
    `\ntest budget [${name}]: pass=${counts.pass} skip=${counts.skip} fail=${counts.fail} ` +
      `(min pass ${leg.minPass}, max skip ${leg.maxSkip})\n`,
  );
  return budgetProblems(leg, counts, exitCode).map((problem) => `[${name}] ${problem}`);
};

if (import.meta.main) {
  const names = process.argv.length > 2 ? process.argv.slice(2) : (HOST_LEGS[platform()] ?? []);
  const legs = names.flatMap((name) => {
    const leg = LEGS[name];
    return leg === undefined ? [] : [{ name, leg }];
  });
  if (names.length === 0 || legs.length !== names.length) {
    process.stderr.write(
      `test budget: no leg for ${JSON.stringify(names.length === 0 ? platform() : names)} ` +
        `(known: ${Object.keys(LEGS).join(', ')})\n`,
    );
    process.exit(1);
  }
  const problems: string[] = [];
  for (const { name, leg } of legs) {
    problems.push(...(await runLeg(name, leg)));
  }
  if (problems.length > 0) {
    process.stdout.write(`TEST BUDGET FAILED:\n  - ${problems.join('\n  - ')}\n`);
    process.exit(1);
  }
  process.stdout.write('test budget OK\n');
}
