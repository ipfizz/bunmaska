/** A subprocess probe's exit code and both output streams. */
export type ProbeRun = { readonly code: number; readonly stdout: string; readonly stderr: string };

/**
 * Runs `argv`, reading stdout and stderr together so a chatty child cannot stall on a full pipe,
 * and kills it after `timeoutMs`: keep that under the test's timeout, so a hung probe fails with
 * its output instead of a bare test timeout.
 */
export const runProbe = async (
  argv: readonly string[],
  options: { readonly timeoutMs: number; readonly env?: Record<string, string | undefined> },
): Promise<ProbeRun> => {
  const proc = Bun.spawn([...argv], {
    env: options.env ?? process.env,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: options.timeoutMs,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
};

/** The failure message for a probe's expects: its exit code and both streams. */
export const probeOutput = ({ code, stdout, stderr }: ProbeRun): string =>
  `probe exited ${code}\n--- stdout\n${stdout}\n--- stderr\n${stderr}`;
