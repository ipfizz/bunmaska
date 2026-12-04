/**
 * Runs `bun test` for each leg and fails on a failing test or on pass/skip/file counts outside the
 * leg's budget, so a suite that silently stops registering fails CI.
 * Rules: CONTRIBUTING, "The budget gate". Usage: `bun scripts/check-test-budget.ts [leg...]`.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';

type Leg = {
  readonly minPass: number;
  readonly maxSkip: number;
  /** Files that register a test: a suite behind a platform `if` that stops matching is no skip. */
  readonly minFiles: number;
  readonly paths?: readonly string[];
  readonly timeoutMs?: number;
  /** Each path in a `bun test` of its own: CEF initializes once per process (D048). */
  readonly processPerPath?: boolean;
};

type Counts = { readonly pass: number; readonly skip: number; readonly fail: number };
type Run = Counts & { readonly files: number };

/**
 * Host legs by `os.platform()`: the full suite on darwin and linux; on Windows the unit tier and its
 * own integration suites on the hosted engine (the rest is not path-portable). Then CI-only legs.
 */
export const LEGS: Readonly<Record<string, Leg>> = {
  darwin: { minPass: 2446, maxSkip: 198, minFiles: 320 }, // skips the suites macos-cross runs
  linux: { minPass: 2239, maxSkip: 228, minFiles: 279 },
  'windows-unit': { minPass: 2112, maxSkip: 33, minFiles: 196, paths: ['tests/unit'] },
  // Without BUNMASKA_TEST_ENGINE_ID naming an installed engine, the engine suites skip past maxSkip.
  'windows-integration': {
    minPass: 117,
    maxSkip: 3,
    minFiles: 30,
    paths: ['tests/integration/windows', 'tests/integration/single-instance-backend.test.ts'],
    timeoutMs: 60000,
  },
  // CI's e2e job: the builds that download another OS's Bun runtime (BUNMASKA_TEST_CROSS_BUILD=1).
  'macos-cross': {
    minPass: 10,
    maxSkip: 0,
    minFiles: 2,
    paths: [
      'tests/integration/cli-build-linux.test.ts',
      'tests/integration/macos/cli-build-windows-cross.test.ts',
    ],
    timeoutMs: 120000,
  },
  // CI's blink job: the API-level e2e suites on the Blink engine BUNMASKA_TEST_ENGINE_ID pins
  // (cocoa-frameless-window's drag test needs CI=true: it takes the foreground). Not protocol-e2e:
  // Blink serves no protocol.handle scheme until D048's phase 2.
  'macos-blink': {
    minPass: 29,
    maxSkip: 0,
    minFiles: 11,
    paths: [
      ...[
        'navigation-e2e',
        'window-open-e2e',
        'ipc-e2e',
        'context-bridge-e2e',
        'execute-javascript-e2e',
        'file-url-e2e',
        'cocoa-frameless-window',
      ].map((suite) => `tests/integration/macos/${suite}.test.ts`),
      ...['preload-e2e', 'isolation-e2e', 'split-eval-e2e', 'electron-preload-e2e'].map(
        (suite) => `tests/integration/e2e/${suite}.test.ts`,
      ),
    ],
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

/** Files a bun junit report lists: bun writes a file's suites only when it registered a test. */
export const countJunitFiles = (xml: string): number =>
  new Set([...xml.matchAll(/<testsuite\b[^>]*?\sfile="([^"]*)"/g)].map((match) => match[1])).size;

/** Why a run breaks `leg`'s budget; empty when it holds. */
export const budgetProblems = (leg: Leg, run: Run, exitCode: number | null): string[] => {
  const { pass, skip, fail, files } = run;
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
  if (files < leg.minFiles) {
    problems.push(
      `only ${files} test files registered a test (< ${leg.minFiles}) - did a platform gate stop matching?`,
    );
  }
  return problems;
};

/** One `bun test` run, its output streamed through, and the summary and junit report it ended with. */
const runTests = async (
  timeout: string,
  paths: readonly string[],
  junitPath: string,
): Promise<{ run: Run; exitCode: number | null }> => {
  const proc = Bun.spawn(
    [
      process.execPath,
      'test',
      '--timeout',
      timeout,
      '--reporter=junit',
      `--reporter-outfile=${junitPath}`,
      ...paths,
    ],
    { stdout: 'inherit', stderr: 'pipe' },
  );
  // Streamed, not buffered: a CI timeout on a hung test must still show how far the run got.
  let stderr = '';
  const decoder = new TextDecoder();
  for await (const chunk of proc.stderr) {
    process.stderr.write(chunk);
    stderr += decoder.decode(chunk, { stream: true });
  }
  const exitCode = await proc.exited;
  let junit = '';
  try {
    junit = readFileSync(junitPath, 'utf8');
  } catch {
    // A run that died before its report counts no files; its exit code is reported too.
  }
  return { run: { ...parseCounts(stderr), files: countJunitFiles(junit) }, exitCode };
};

/** Runs one leg's tests and reports what breaks its budget. */
const runLeg = async (name: string, leg: Leg): Promise<string[]> => {
  const timeout = String(leg.timeoutMs ?? 30000);
  const paths = leg.paths ?? [];
  const reports = mkdtempSync(join(tmpdir(), 'bunmaska-budget-'));
  let total: Run = { pass: 0, skip: 0, fail: 0, files: 0 };
  let exitCode: number | null = 0;
  try {
    const batches = leg.processPerPath === true ? paths.map((path) => [path]) : [paths];
    for (const [index, batch] of batches.entries()) {
      const { run, exitCode: code } = await runTests(timeout, batch, join(reports, `${index}.xml`));
      total = {
        pass: total.pass + run.pass,
        skip: total.skip + run.skip,
        fail: total.fail + run.fail,
        files: total.files + run.files,
      };
      exitCode = exitCode === 0 ? code : exitCode;
    }
  } finally {
    rmSync(reports, { recursive: true, force: true });
  }
  process.stdout.write(
    `\ntest budget [${name}]: pass=${total.pass} skip=${total.skip} fail=${total.fail} ` +
      `files=${total.files} (min pass ${leg.minPass}, max skip ${leg.maxSkip}, ` +
      `min files ${leg.minFiles})\n`,
  );
  return budgetProblems(leg, total, exitCode).map((problem) => `[${name}] ${problem}`);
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
