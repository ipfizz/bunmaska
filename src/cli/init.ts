import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { InvalidArgumentError } from '../common/errors';
import { slugifyName } from '../common/manifest';
import { BUNMASKA_VERSION } from '../common/version';
import { DEV_STATE_FILE } from './dev-watch';

/** A scaffold file; `path` is relative to the project root. */
export type ScaffoldFile = { readonly path: string; readonly contents: string };

/** `slug` names the package: Latin letters, digits and hyphens. */
export type TemplateVars = { readonly name: string; readonly id: string; readonly slug: string };

const packageJson = (vars: TemplateVars): string =>
  `${JSON.stringify(
    {
      name: vars.slug,
      version: '0.1.0',
      private: true,
      type: 'module',
      scripts: {
        start: 'bunmaska run src/main.ts',
        dev: 'bunmaska dev',
        build: 'bunmaska build --out out',
      },
      dependencies: {
        bunmaska: `^${BUNMASKA_VERSION}`,
      },
      devDependencies: {
        '@types/bun': 'latest',
      },
    },
    null,
    2,
  )}\n`;

const tsconfigJson = (): string =>
  `${JSON.stringify(
    {
      compilerOptions: {
        target: 'ESNext',
        module: 'Preserve',
        moduleResolution: 'bundler',
        lib: ['ESNext', 'DOM'],
        types: ['bun'],
        strict: true,
        skipLibCheck: true,
        noEmit: true,
      },
      include: ['src', 'bunmaska.config.ts'],
    },
    null,
    2,
  )}\n`;

const configTs = (vars: TemplateVars): string =>
  `import { defineConfig } from 'bunmaska/config';

export default defineConfig({
  name: ${JSON.stringify(vars.name)},
  id: ${JSON.stringify(vars.id)},
  entry: 'src/main.ts',
  // renderer: { entry: 'src/renderer/main.tsx' }, // bunmaska.org/docs/building
});
`;

const mainTs = (vars: TemplateVars): string =>
  `import { join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'bunmaska';

ipcMain.handle('ping', () => 'pong');

const createWindow = (): void => {
  const win = new BrowserWindow({
    width: 900,
    height: 680,
    title: ${JSON.stringify(vars.name)},
    webPreferences: {
      preload: join(import.meta.dir, 'preload.js'),
    },
  });
  win.loadFile(join(import.meta.dir, 'index.html'));
};

app.whenReady().then(createWindow);

// On macOS apps usually stay alive until Cmd-Q and reopen a window from the Dock.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
app.on('activate', (_event, hasVisibleWindows) => {
  if (!hasVisibleWindows) {
    createWindow();
  }
});
`;

const preloadJs = (): string =>
  `// An Electron preload, run before the page in a world of its own: bunmaska.org/docs/concepts/ipc
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  ping: () => ipcRenderer.invoke('ping'),
});
`;

const indexHtml = (vars: TemplateVars): string =>
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${Bun.escapeHTML(vars.name)}</title>
    <style>
      body {
        font-family: system-ui, sans-serif;
        display: grid;
        place-items: center;
        height: 100vh;
        margin: 0;
        background: #0b0b0f;
        color: #f4f4f5;
      }
      button {
        font: inherit;
        padding: 0.6rem 1.2rem;
        border-radius: 8px;
        border: 1px solid #3f3f46;
        background: #18181b;
        color: inherit;
        cursor: pointer;
      }
      #out {
        margin-top: 1rem;
        opacity: 0.7;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>${Bun.escapeHTML(vars.name)}</h1>
      <button id="ping">Ping the main process</button>
      <p id="out"></p>
    </main>
    <script>
      const out = document.getElementById('out');
      document.getElementById('ping').addEventListener('click', async () => {
        const reply = await window.api.ping();
        out.textContent = 'main replied: ' + reply;
      });
    </script>
  </body>
</html>
`;

const gitignore = (): string =>
  `node_modules/
out/
dist/
*.app/
*.dmg
*.tar.gz
*.tar.zst
*.deb
*.log
update-signing-key.pem
${DEV_STATE_FILE}
`;

const readme = (vars: TemplateVars): string =>
  `# ${vars.name}

A desktop app built with [Bunmaska](https://github.com/ipfizz/bunmaska) - a
drop-in Electron replacement on Bun + system WebKit.

## Develop

\`\`\`sh
bun install
bun run dev      # bunmaska dev: runs src/main.ts and reloads on change
\`\`\`

## Build a distributable

\`\`\`sh
bun run build    # into out/<os>-<arch>/: a .app (macOS), AppDir + .deb (Linux) or .zip (Windows)
\`\`\`

The app's name, bundle id and entry are declared in \`bunmaska.config.ts\`.
`;

export const initTemplateFiles = (vars: TemplateVars): readonly ScaffoldFile[] => [
  { path: 'package.json', contents: packageJson(vars) },
  { path: 'tsconfig.json', contents: tsconfigJson() },
  { path: 'bunmaska.config.ts', contents: configTs(vars) },
  { path: 'src/main.ts', contents: mainTs(vars) },
  { path: 'src/preload.js', contents: preloadJs() },
  { path: 'src/index.html', contents: indexHtml(vars) },
  { path: '.gitignore', contents: gitignore() },
  { path: 'README.md', contents: readme(vars) },
];

export type ScaffoldDeps = {
  readonly exists: (path: string) => boolean;
  readonly mkdir: (path: string) => void;
  readonly writeFile: (path: string, contents: string) => void;
};

const defaultDeps: ScaffoldDeps = {
  exists: existsSync,
  mkdir: (path) => {
    mkdirSync(path, { recursive: true });
  },
  writeFile: (path, contents) => {
    writeFileSync(path, contents);
  },
};

/** All-or-nothing: throws before writing if any target exists; returns the paths written. */
export const scaffoldProject = (
  dir: string,
  files: readonly ScaffoldFile[],
  deps: ScaffoldDeps = defaultDeps,
): string[] => {
  const root = resolve(dir);
  for (const file of files) {
    const full = join(root, file.path);
    if (deps.exists(full)) {
      throw new Error(`bunmaska init: refusing to overwrite existing file ${full}`);
    }
  }
  const written: string[] = [];
  for (const file of files) {
    const full = join(root, file.path);
    deps.mkdir(dirname(full));
    deps.writeFile(full, file.contents);
    written.push(full);
  }
  return written;
};

/** The directory's base name, or `bunmaska-app` at the filesystem root. */
export const deriveProjectName = (dir: string): string => basename(resolve(dir)) || 'bunmaska-app';

export type InitResult = {
  readonly dir: string;
  readonly name: string;
  readonly written: readonly string[];
};

const BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

/**
 * The package slug and bundle id: from the name, else the folder, else the `--id`'s last part. A
 * name with no Latin letter or digit would slug to `app` for every such app, so it never does.
 */
export const projectIdentity = (
  name: string,
  dir: string,
  id: string | undefined,
): { readonly slug: string; readonly id: string } => {
  if (id !== undefined && !BUNDLE_ID.test(id)) {
    throw new InvalidArgumentError(
      `bunmaska init: --id must be a reverse-DNS id of letters, digits and hyphens (com.example.notes), got ${JSON.stringify(id)}`,
    );
  }
  const source = [name, basename(dir), id?.split('.').pop() ?? ''].find((part) =>
    /[a-z0-9]/i.test(part),
  );
  if (source === undefined) {
    throw new InvalidArgumentError(
      `bunmaska init: "${name}" has no Latin letter or digit to name the package and bundle id ` +
        `after; pass one: bunmaska init ${name} --id com.example.notes`,
    );
  }
  const slug = slugifyName(source);
  return { slug, id: id ?? `com.example.${slug}` };
};

/** Scaffolds a project, by default with bundle id `com.example.<slug>`; throws if any target exists. */
export const runInit = (
  targetDir: string,
  options: { readonly name?: string; readonly id?: string } = {},
  deps: ScaffoldDeps = defaultDeps,
): InitResult => {
  const dir = resolve(targetDir);
  const name = options.name?.trim() || deriveProjectName(dir);
  const files = initTemplateFiles({ name, ...projectIdentity(name, dir, options.id) });
  const written = scaffoldProject(dir, files, deps);
  return { dir, name, written };
};
