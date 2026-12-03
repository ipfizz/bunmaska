import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rendererOutDir } from '../../../src/common/config-schema';
import { buildRenderer, devRendererBuild } from '../../../src/cli/renderer-build';
import { tempProject } from '../../helpers/temp-project';

const makeProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-renderer-'));
  mkdirSync(join(dir, 'src', 'renderer'), { recursive: true });
  writeFileSync(join(dir, 'src', 'renderer', 'main.ts'), "document.title = 'built';\n");
  writeFileSync(join(dir, 'src', 'renderer', 'index.html'), '<!doctype html><body></body>\n');
  return dir;
};

describe('rendererOutDir', () => {
  test('defaults to dist/renderer', () => {
    expect(rendererOutDir({ entry: 'src/renderer/main.ts' })).toBe('dist/renderer');
    expect(rendererOutDir({ entry: 'e', outDir: 'out/r' })).toBe('out/r');
  });
});

describe('buildRenderer', () => {
  test('bundles the entry as a classic IIFE', async () => {
    const dir = makeProject();
    const result = await buildRenderer(dir, { entry: 'src/renderer/main.ts' });
    expect(result.written).toContain('main.js');
    const bundle = readFileSync(join(result.outDir, 'main.js'), 'utf8');
    // A module bundle would carry import/export; file:// cannot load those.
    expect(bundle).not.toContain('export ');
    expect(bundle).not.toMatch(/^import /m);
  });

  test('defines NODE_ENV from the mode: production by default, development for dev', async () => {
    const dir = makeProject();
    writeFileSync(join(dir, 'src', 'renderer', 'main.ts'), 'console.log(process.env.NODE_ENV);\n');
    const prod = await buildRenderer(dir, { entry: 'src/renderer/main.ts' });
    expect(readFileSync(join(prod.outDir, 'main.js'), 'utf8')).toContain('"production"');
    const dev = await buildRenderer(dir, { entry: 'src/renderer/main.ts' }, 'development');
    expect(readFileSync(join(dev.outDir, 'main.js'), 'utf8')).toContain('"development"');
  });

  test('copies the configured static files into the output', async () => {
    const dir = makeProject();
    const result = await buildRenderer(dir, {
      entry: 'src/renderer/main.ts',
      copy: ['src/renderer/index.html'],
    });
    expect(result.written).toContain('index.html');
    expect(readFileSync(join(result.outDir, 'index.html'), 'utf8')).toContain('<!doctype html>');
  });

  test('throws a named error for a missing entry or copy source', async () => {
    const dir = makeProject();
    await expect(buildRenderer(dir, { entry: 'src/renderer/nope.ts' })).rejects.toThrow(
      /renderer.entry not found/,
    );
    await expect(
      buildRenderer(dir, { entry: 'src/renderer/main.ts', copy: ['missing.html'] }),
    ).rejects.toThrow(/renderer.copy source not found/);
  });

  test('a bundle error names the entry and the parser diagnostic', async () => {
    const dir = makeProject();
    writeFileSync(join(dir, 'src', 'renderer', 'main.ts'), 'const x = ;\n');
    await expect(buildRenderer(dir, { entry: 'src/renderer/main.ts' })).rejects.toThrow(
      /renderer build failed for .*main\.ts:\nUnexpected ;/,
    );
  });
});

describe('devRendererBuild', () => {
  test('removes what an earlier rebuild wrote and this one did not, and nothing else', async () => {
    using p = tempProject({
      'src/renderer/main.ts': "document.title = 'x';\n",
      'assets/a.png': 'a',
      'assets/b.png': 'b',
      'dist/renderer/mine.txt': 'the developer put this here',
    });
    const rebuild = devRendererBuild(p.dir, { entry: 'src/renderer/main.ts', copy: ['assets'] });
    await rebuild();
    rmSync(join(p.dir, 'assets', 'b.png'));
    await rebuild();
    expect(existsSync(join(p.dir, 'dist/renderer/assets/a.png'))).toBe(true);
    expect(existsSync(join(p.dir, 'dist/renderer/assets/b.png'))).toBe(false);
    expect(existsSync(join(p.dir, 'dist/renderer/mine.txt'))).toBe(true);
  });
});

describe('buildRenderer JSX runtime', () => {
  test('a production build calls the production JSX runtime, never jsxDEV', async () => {
    // Production React stubs jsxDEV out: a bundle that calls it renders a blank window.
    const runtime = (name: string): string =>
      `export const ${name} = (type, props) => ({ type, props });\nexport const Fragment = 'F';\n`;
    using p = tempProject({
      'tsconfig.json': '{ "compilerOptions": { "jsx": "react-jsx" } }',
      'node_modules/react/package.json': JSON.stringify({
        name: 'react',
        exports: { './jsx-runtime': './jsx-runtime.js', './jsx-dev-runtime': './jsx-dev.js' },
      }),
      'node_modules/react/jsx-runtime.js': `${runtime('jsx')}export const jsxs = jsx;\n`,
      'node_modules/react/jsx-dev.js': runtime('jsxDEV'),
      'src/renderer/main.tsx': 'globalThis.view = <div>hi</div>;\n',
    });
    const renderer = { entry: 'src/renderer/main.tsx' };
    const bundle = (): string => readFileSync(join(p.dir, 'dist/renderer/main.js'), 'utf8');
    await buildRenderer(p.dir, renderer, 'production');
    expect(bundle()).not.toContain('jsxDEV');
    await buildRenderer(p.dir, renderer, 'development');
    expect(bundle()).toContain('jsxDEV');
  });
});
