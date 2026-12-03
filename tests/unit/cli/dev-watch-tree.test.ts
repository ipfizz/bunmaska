import { describe, expect, test } from 'bun:test';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type WatchFn, watchTree } from '../../../src/cli/dev-watch-tree';
import { currentPlatform, type Platform } from '../../../src/common/platform';
import { tempProject } from '../../helpers/temp-project';

const noop = (): void => undefined;

describe('watchTree errors', () => {
  test('a watch error re-arms once; a second one stops dev with the reason', () => {
    const onError: ((error: Error) => void)[] = [];
    let watches = 0;
    const watch: WatchFn = () => {
      watches += 1;
      return {
        on: (_event, listener) => onError.push(listener),
        close: noop,
      };
    };
    using p = tempProject({ 'src/main.ts': '' });
    const warned: string[] = [];
    const fatal: string[] = [];
    watchTree(p.dir, noop, {
      watch,
      platform: 'macos',
      warn: (message) => warned.push(message),
      onFatal: (message) => fatal.push(message),
    });
    onError[0]?.(new Error('ENOSPC'));
    expect(watches).toBe(2);
    expect(warned).toHaveLength(1);
    expect(fatal).toEqual([]);
    onError[1]?.(new Error('ENOSPC'));
    expect(fatal).toEqual(['file watching stopped (ENOSPC)']);
  });
});

/** Resolves true once `seen` holds `relPath`, or false after three seconds. */
const sees = async (seen: readonly string[], relPath: string): Promise<boolean> => {
  for (let waited = 0; waited < 3000; waited += 25) {
    if (seen.includes(relPath)) {
      return true;
    }
    await Bun.sleep(25);
  }
  return false;
};

describe('watchTree on real files', () => {
  test.each<Platform>([
    ...new Set<Platform>([currentPlatform(), 'linux']),
  ])('reports an in-place and an atomic save (%s watch set)', async (platform) => {
    using p = tempProject({ 'src/main.ts': 'v1', 'src/other.ts': 'x' });
    const seen: string[] = [];
    const tree = watchTree(p.dir, (rel) => seen.push(rel), {
      platform,
      warn: noop,
      onFatal: noop,
    });
    try {
      // FSEvents reports only what happens after its stream has started.
      await Bun.sleep(200);
      p.write('src/main.ts', 'v2');
      expect(await sees(seen, 'src/main.ts')).toBe(true);
      writeFileSync(join(p.dir, 'src', '.other.ts.tmp'), 'y');
      renameSync(join(p.dir, 'src', '.other.ts.tmp'), join(p.dir, 'src', 'other.ts'));
      expect(await sees(seen, 'src/other.ts')).toBe(true);
    } finally {
      tree.close();
    }
  });
});
