import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withLock } from '../../../src/common/engine-lock';
import { settled } from '../../helpers/settled';

const tmpDirs: string[] = [];
const makeTmpDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-store-'));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('withLock', () => {
  test('runs the body and releases the lock', async () => {
    const root = makeTmpDir();
    const value = await withLock(root, async () => 42);
    expect(value).toBe(42);
    expect(existsSync(join(root, '__dirlock'))).toBe(false);
  });

  test('releases the lock even when the body throws', async () => {
    const root = makeTmpDir();
    expect(
      await settled(
        withLock(root, async () => {
          throw new Error('boom');
        }),
      ),
    ).toThrow('boom');
    expect(existsSync(join(root, '__dirlock'))).toBe(false);
  });

  test('steals a lock left behind by a dead process instead of timing out', async () => {
    const root = makeTmpDir();
    const dead = Bun.spawnSync([process.execPath, '-e', '']).pid;
    writeFileSync(join(root, '__dirlock'), String(dead));
    expect(await withLock(root, async () => 'ran')).toBe('ran');
  }, 3000);

  test('releases only a lock it still owns', async () => {
    const root = makeTmpDir();
    const lock = join(root, '__dirlock');
    await withLock(root, async () => {
      writeFileSync(lock, '424242'); // another process took the lock over
    });
    expect(readFileSync(lock, 'utf8')).toBe('424242');
  });

  test('concurrent processes never error or overlap in the critical section', async () => {
    const root = makeTmpDir();
    const store = join(import.meta.dir, '../../../src/common/engine-lock.ts');
    const inside = join(root, 'inside');
    const worker = `
      import { rmSync, writeFileSync } from 'node:fs';
      import { withLock } from ${JSON.stringify(store)};
      let errors = 0;
      const end = Date.now() + 1500;
      while (Date.now() < end) {
        try {
          await withLock(${JSON.stringify(root)}, async () => {
            writeFileSync(${JSON.stringify(inside)}, '', { flag: 'wx' });
            rmSync(${JSON.stringify(inside)});
          });
        } catch (error) {
          errors += 1;
          console.error(String(error));
        }
      }
      console.log(errors);`;
    const procs = Array.from({ length: 4 }, () =>
      Bun.spawn([process.execPath, '-e', worker], { stdout: 'pipe', stderr: 'pipe' }),
    );
    // Each worker's error count, then the errors themselves, so a failure says what went wrong.
    const outs = await Promise.all(
      procs.map(async (p) => {
        const [out, err] = await Promise.all([
          new Response(p.stdout).text(),
          new Response(p.stderr).text(),
        ]);
        return `${out}${err}`.trim();
      }),
    );
    expect(outs).toEqual(['0', '0', '0', '0']);
  }, 15000);

  test('serializes concurrent critical sections', async () => {
    const root = makeTmpDir();
    const trace: string[] = [];
    const crit = (tag: string) =>
      withLock(root, async () => {
        trace.push(`${tag}:enter`);
        await Bun.sleep(5);
        trace.push(`${tag}:exit`);
      });
    await Promise.all([crit('a'), crit('b')]);
    // Whichever ran first must fully finish before the other enters.
    expect(trace).toContain('a:enter');
    expect(trace).toContain('b:enter');
    const firstExit = trace.indexOf(`${trace[0]?.split(':')[0]}:exit`);
    const otherEnter = trace.findIndex(
      (t) => t.endsWith(':enter') && !t.startsWith(trace[0]?.split(':')[0] ?? ''),
    );
    expect(firstExit).toBeLessThan(otherEnter);
  });
});
