import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { resolveEntry } from '../../../src/cli/project';
import { tempProject } from '../../helpers/temp-project';

describe('resolveEntry', () => {
  test('the argument wins, then the config, then package.json main, then the fallback', () => {
    using p = tempProject({ 'package.json': '{ "main": "main.js" }' });
    expect(resolveEntry('b.ts', { entry: 'a.ts' }, 'src/main.ts', p.dir)).toEqual({
      entry: 'b.ts',
      source: 'argument',
    });
    expect(resolveEntry(undefined, { entry: 'a.ts' }, 'src/main.ts', p.dir)?.source).toBe('config');
    expect(resolveEntry(undefined, {}, 'src/main.ts', p.dir)).toEqual({
      entry: 'main.js',
      source: 'package.json',
    });
    using bare = tempProject({});
    expect(resolveEntry(undefined, {}, 'src/main.ts', bare.dir)?.source).toBe('default');
    expect(resolveEntry(undefined, {}, undefined, bare.dir)).toBeUndefined();
  });

  test('a directory runs its package.json main, else index.js, as electron <dir> does', () => {
    using p = tempProject({
      'app/package.json': '{ "main": "src/start.js" }',
      'plain/index.js': '',
    });
    expect(resolveEntry('.', {}, undefined, join(p.dir, 'app'))?.entry).toBe(
      join('src', 'start.js'),
    );
    expect(resolveEntry('app', {}, undefined, p.dir)?.entry).toBe(join('app', 'src', 'start.js'));
    expect(resolveEntry('plain', {}, undefined, p.dir)?.entry).toBe(join('plain', 'index.js'));
  });
});
