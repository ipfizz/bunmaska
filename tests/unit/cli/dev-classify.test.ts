import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { type DevProject, devClassifier, devProject } from '../../../src/cli/dev-classify';
import { tempProject } from '../../helpers/temp-project';

const classifierFor = (dir: string, rest: Omit<DevProject, 'dir'>) =>
  devClassifier({ dir, ...rest });

const noop = (): void => undefined;

describe('devClassifier main graph', () => {
  test('restarts for the entry and every local module it imports, .js included', () => {
    using p = tempProject({
      'main.js': "const ipc = require('./ipc.js');",
      'ipc.js': 'module.exports = {};',
      'renderer.js': 'document.title = "x";',
    });
    const classify = classifierFor(p.dir, { entry: 'main.js' });
    expect(classify('main.js')).toBe('restart');
    expect(classify('ipc.js')).toBe('restart');
    expect(classify('renderer.js')).toBe('reload');
  });

  test('follows tsconfig path aliases and # subpath imports', () => {
    using p = tempProject({
      'tsconfig.json':
        '{\n  // aliases\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } },\n}\n',
      'package.json': '{ "imports": { "#state": "./src/state.ts" } }',
      'src/main.ts': "import { a } from '@/lib/a';\nimport { s } from '#state';\n",
      'src/lib/a.ts': 'export const a = 1;',
      'src/state.ts': 'export const s = 1;',
    });
    const classify = classifierFor(p.dir, { entry: 'src/main.ts' });
    expect(classify('src/lib/a.ts')).toBe('restart');
    expect(classify('src/state.ts')).toBe('restart');
  });

  test('an import added to a main module is tracked from its next edit', () => {
    using p = tempProject({ 'main.js': '', 'late.js': '' });
    const classify = classifierFor(p.dir, { entry: 'main.js' });
    expect(classify('late.js')).toBe('reload');
    p.write('main.js', "require('./late.js');");
    expect(classify('main.js')).toBe('restart');
    expect(classify('late.js')).toBe('restart');
  });

  test('watches source folders that merely share a build-output name', () => {
    using p = tempProject({
      'src/main.ts': "import './build/config';",
      'src/build/config.ts': '',
    });
    expect(classifierFor(p.dir, { entry: 'src/main.ts' })('src/build/config.ts')).toBe('restart');
  });
});

describe('devClassifier outside every graph', () => {
  test('reloads web files and ignores TypeScript only another bundler reads', () => {
    // A Vite renderer with no renderer block: its own HMR handles the .tsx.
    using p = tempProject({ 'src/main.ts': '', 'src/renderer/App.tsx': '' });
    const classify = classifierFor(p.dir, { entry: 'src/main.ts' });
    expect(classify('src/renderer/App.tsx')).toBe('ignore');
    expect(classify('src/index.html')).toBe('reload');
    expect(classify('src/styles.css')).toBe('reload');
    expect(classify('dist/assets/app.js')).toBe('reload');
  });

  test('ignores what the app and the build write', () => {
    using p = tempProject({ 'src/main.ts': '' });
    const classify = classifierFor(p.dir, { entry: 'src/main.ts' });
    expect(classify('app.db')).toBe('ignore');
    expect(classify('app.db-wal')).toBe('ignore');
    expect(classify('debug.log')).toBe('ignore');
    expect(classify('dist/linux-x64/Demo/usr/lib/demo/preload.js')).toBe('ignore');
    expect(classify('windows-x64/Demo/package.json')).toBe('ignore');
    expect(classify('dist/macos-arm64/Demo.app/Contents/Resources/index.html')).toBe('ignore');
    expect(classify('out/x.js')).toBe('ignore');
  });

  test('ignores dependencies, dot folders and dotfiles', () => {
    const classify = classifierFor(resolve('/proj'), { entry: 'src/main.ts' });
    expect(classify('node_modules/x/index.js')).toBe('ignore');
    expect(classify('.git/HEAD')).toBe('ignore');
    expect(classify('.idea/workspace.xml')).toBe('ignore');
    expect(classify('src/.main.ts.swp')).toBe('ignore');
    expect(classify('')).toBe('ignore');
  });
});

describe('devClassifier preloads', () => {
  test('a configured preload and the modules it imports restart', () => {
    using p = tempProject({
      'src/main.ts': '',
      'src/bridge.js': "require('./bridge-api.js');",
      'src/bridge-api.js': '',
    });
    const classify = classifierFor(p.dir, {
      entry: 'src/main.ts',
      preloads: () => ['src/bridge.js'],
    });
    expect(classify('src/bridge.js')).toBe('restart');
    expect(classify('src/bridge-api.js')).toBe('restart');
  });

  test('a preload a window recorded under any name restarts, with what it imports', () => {
    using p = tempProject({
      'src/main.ts': '',
      'src/bridge.js': "require('./api.js');",
      'src/api.js': '',
      '.bunmaska-dev-state.json': '{}',
    });
    const statePath = join(p.dir, '.bunmaska-dev-state.json');
    const classify = devClassifier(devProject(p.dir, {}, 'src/main.ts', { log: noop, statePath }));
    expect(classify('src/api.js')).toBe('reload');
    p.write(
      '.bunmaska-dev-state.json',
      JSON.stringify({ preloads: [join(p.dir, 'src/bridge.js')] }),
    );
    expect(classify('src/bridge.js')).toBe('restart');
    expect(classify('src/api.js')).toBe('restart');
  });

  test('a script whose path names a preload restarts; a renderer scene named so rebuilds', () => {
    using p = tempProject({ 'src/main.ts': '', 'src/renderer/main.ts': '' });
    const classify = classifierFor(p.dir, {
      entry: 'src/main.ts',
      renderer: { entry: 'src/renderer/main.ts', outDir: 'dist/renderer', copy: [] },
    });
    expect(classify('src/preload/index.ts')).toBe('restart');
    expect(classify('src/renderer/scenes/Preload.ts')).toBe('rebuild');
  });
});

describe('devClassifier renderer', () => {
  test('rebuilds for anything the renderer entry imports, inside its folder or not', () => {
    using p = tempProject({
      'src/main.ts': '',
      'src/renderer/main.tsx': "import en from '../locales/en.json';\nimport '../shared/ui';",
      'src/locales/en.json': '{}',
      'src/shared/ui.ts': '',
      'src/renderer/App.tsx': '',
    });
    const classify = classifierFor(p.dir, {
      entry: 'src/main.ts',
      renderer: { entry: 'src/renderer/main.tsx', outDir: 'dist/renderer', copy: [] },
    });
    expect(classify('src/locales/en.json')).toBe('rebuild');
    expect(classify('src/shared/ui.ts')).toBe('rebuild');
    expect(classify('src/renderer/App.tsx')).toBe('rebuild');
    expect(classify('dist/renderer/main.js')).toBe('reload');
  });

  test('a module both processes import restarts: the restart rebuilds first', () => {
    using p = tempProject({
      'src/main.ts': "import { load } from './state';",
      'src/state.ts': '',
      'src/index.tsx': "import { load } from './state';",
    });
    const classify = classifierFor(p.dir, {
      entry: 'src/main.ts',
      renderer: { entry: 'src/index.tsx', outDir: 'dist/renderer', copy: [] },
    });
    expect(classify('src/state.ts')).toBe('restart');
    expect(classify('src/index.tsx')).toBe('rebuild');
  });

  test('a copy source rebuilds; its output reloads, or restarts for a preload', () => {
    const classify = classifierFor(resolve('/proj'), {
      entry: 'src/main.ts',
      renderer: {
        entry: 'src/renderer/main.ts',
        outDir: 'dist/renderer',
        copy: ['src/index.html', 'src/preload.js', 'assets'],
      },
    });
    expect(classify('src/index.html')).toBe('rebuild');
    expect(classify('src/preload.js')).toBe('rebuild');
    expect(classify('assets/sfx/jump.ogg')).toBe('rebuild');
    expect(classify('dist/renderer/index.html')).toBe('reload');
    expect(classify('dist/renderer/preload.js')).toBe('restart');
  });

  test('an outDir inside the renderer folder reloads on its output writes', () => {
    const classify = classifierFor(resolve('/proj'), {
      entry: 'src/main.ts',
      renderer: { entry: 'src/renderer/main.tsx', outDir: 'src/renderer/dist', copy: [] },
    });
    expect(classify('src/renderer/dist/main.js')).toBe('reload');
    expect(classify('src/renderer/App.tsx')).toBe('rebuild');
  });
});

describe('devProject', () => {
  const DIR = resolve('/proj');

  test.each([
    ['src/renderer/main.tsx'],
    ['./src/renderer/main.tsx'],
    [join(DIR, 'src/renderer/main.tsx')],
  ])('renderer entry %s rebuilds on a renderer source edit', (entry) => {
    const classify = devClassifier(
      devProject(DIR, { renderer: { entry } }, 'src/main.ts', { log: noop }),
    );
    expect(classify('src/renderer/App.tsx')).toBe('rebuild');
    expect(classify('src/main.ts')).toBe('restart');
  });

  test('an absolute copy path rebuilds, and an outDir under out/ reloads', () => {
    const renderer = {
      entry: 'src/renderer/main.ts',
      outDir: 'out/renderer',
      copy: [join(DIR, 'assets')],
    };
    const classify = devClassifier(devProject(DIR, { renderer }, 'src/main.ts', { log: noop }));
    expect(classify('assets/sfx/jump.ogg')).toBe('rebuild');
    expect(classify('out/renderer/main.js')).toBe('reload');
    expect(classify('out/main/index.js')).toBe('ignore');
  });

  test('a configured path outside the project is reported, since nothing can watch it', () => {
    const warned: string[] = [];
    const warn = (message: string): void => {
      warned.push(message);
    };
    const renderer = { entry: 'src/renderer/main.ts', copy: ['../shared/assets'] };
    devProject(DIR, { renderer }, 'src/main.ts', { log: noop, warn });
    expect(warned.join('\n')).toContain('renderer.copy ../shared/assets is outside the project');
  });

  test('a config edit asks for a dev restart instead of a stale child restart', () => {
    const logged: string[] = [];
    const log = (message: string): void => {
      logged.push(message);
    };
    const classify = devClassifier(devProject(DIR, {}, 'src/main.ts', { log }));
    expect(classify('bunmaska.config.ts')).toBe('ignore');
    expect(logged.join('\n')).toContain('restart bunmaska dev');
  });
});
