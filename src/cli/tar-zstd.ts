import { BunmaskaError } from '../common/errors';

/**
 * A zstd-compressed tar of `entry`, named relative to `cwd`: never an absolute path or `-C`,
 * which Windows bsdtar mangles (backslashes) and GNU tar on Windows reads as a remote host.
 * pax stores names as UTF-8, so a non-ASCII app name packed by GNU tar survives Windows' tar.
 */
export const tarZstd = async (
  cwd: string,
  entry: string,
  excludes: readonly string[] = [],
): Promise<Uint8Array> => {
  const exclude = excludes.flatMap((pattern) => ['--exclude', pattern]);
  const proc = Bun.spawn(['tar', '--format=pax', ...exclude, '-cf', '-', entry], {
    cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [tarBytes, stderr] = await Promise.all([
    new Response(proc.stdout).bytes(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  if (code !== 0) {
    throw new BunmaskaError(`tar of ${entry} in ${cwd} exited ${code}: ${stderr.trim()}`, {
      code: 'ERR_TAR',
    });
  }
  return Bun.zstdCompressSync(tarBytes);
};
