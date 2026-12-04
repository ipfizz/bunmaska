import { describe, expect, test } from 'bun:test';
import type { MenuItemOptions } from '../../../../src/main/api/menu';
import { resolveRole } from '../../../../src/main/api/menu-roles';

const notes = { appName: 'Notes' };

/** A submenu template as role names, `separator`, or a nested submenu's label. */
const shape = (items: ReadonlyArray<MenuItemOptions> | undefined): string[] =>
  (items ?? []).map(
    (item) => item.role ?? (item.type === 'separator' ? 'separator' : item.label) ?? '',
  );

describe('resolveRole labels and accelerators (Electron per OS)', () => {
  test('app-named roles carry the app name where Electron does', () => {
    expect(resolveRole('about', { ...notes, platform: 'macos' })?.label).toBe('About Notes');
    expect(resolveRole('about', { ...notes, platform: 'linux' })?.label).toBe('About');
    expect(resolveRole('hide', { ...notes, platform: 'macos' })?.label).toBe('Hide Notes');
    expect(resolveRole('appMenu', { ...notes, platform: 'macos' })?.label).toBe('Notes');
  });

  test('quit is Quit <app> on macOS, Exit with no accelerator on Windows, Quit on Linux', () => {
    expect(resolveRole('quit', { ...notes, platform: 'macos' })).toMatchObject({
      label: 'Quit Notes',
      accelerator: 'CommandOrControl+Q',
    });
    const exit = resolveRole('quit', { ...notes, platform: 'windows' });
    expect(exit?.label).toBe('Exit');
    expect(exit?.accelerator).toBeUndefined();
    expect(resolveRole('quit', { ...notes, platform: 'linux' })?.label).toBe('Quit');
  });

  test('the view roles get their labels and accelerators instead of their raw names', () => {
    const mac = { ...notes, platform: 'macos' } as const;
    expect(resolveRole('reload', mac)).toMatchObject({
      label: 'Reload',
      accelerator: 'CmdOrCtrl+R',
    });
    expect(resolveRole('resetZoom', mac)?.label).toBe('Actual Size');
    expect(resolveRole('zoomIn', mac)?.accelerator).toBe('CommandOrControl+Plus');
    expect(resolveRole('toggleDevTools', mac)?.accelerator).toBe('Alt+Command+I');
    expect(resolveRole('toggleDevTools', { ...notes, platform: 'linux' })?.accelerator).toBe(
      'Ctrl+Shift+I',
    );
    expect(resolveRole('front', mac)?.label).toBe('Bring All to Front');
  });

  test('roles match case-insensitively; an unknown role resolves to nothing', () => {
    expect(resolveRole('SELECTALL', { ...notes, platform: 'linux' })?.role).toBe('selectAll');
    expect(resolveRole('nope', { ...notes, platform: 'linux' })).toBeUndefined();
  });
});

describe("resolveRole macro submenus (Electron's per-OS templates)", () => {
  test('appMenu holds About, Services, Hide, Hide Others, Show All and Quit', () => {
    expect(shape(resolveRole('appMenu', { ...notes, platform: 'macos' })?.submenu)).toEqual([
      'about',
      'separator',
      'services',
      'separator',
      'hide',
      'hideOthers',
      'unhide',
      'separator',
      'quit',
    ]);
  });

  test('fileMenu closes the window on macOS and quits elsewhere', () => {
    expect(shape(resolveRole('fileMenu', { ...notes, platform: 'macos' })?.submenu)).toEqual([
      'close',
    ]);
    expect(shape(resolveRole('fileMenu', { ...notes, platform: 'windows' })?.submenu)).toEqual([
      'quit',
    ]);
  });

  test('editMenu adds the macOS substitutions and speech submenus', () => {
    expect(shape(resolveRole('editMenu', { ...notes, platform: 'macos' })?.submenu)).toEqual([
      'undo',
      'redo',
      'separator',
      'cut',
      'copy',
      'paste',
      'pasteAndMatchStyle',
      'delete',
      'selectAll',
      'separator',
      'Substitutions',
      'Speech',
    ]);
    expect(shape(resolveRole('editMenu', { ...notes, platform: 'linux' })?.submenu)).toEqual([
      'undo',
      'redo',
      'separator',
      'cut',
      'copy',
      'paste',
      'delete',
      'separator',
      'selectAll',
    ]);
  });

  test('viewMenu holds the reload, devtools, zoom and full-screen roles', () => {
    expect(shape(resolveRole('viewMenu', { ...notes, platform: 'linux' })?.submenu)).toEqual([
      'reload',
      'forceReload',
      'toggleDevTools',
      'separator',
      'resetZoom',
      'zoomIn',
      'zoomOut',
      'separator',
      'togglefullscreen',
    ]);
  });

  test('windowMenu brings all to front on macOS and closes elsewhere', () => {
    expect(shape(resolveRole('windowMenu', { ...notes, platform: 'macos' })?.submenu)).toEqual([
      'minimize',
      'zoom',
      'separator',
      'front',
    ]);
    expect(shape(resolveRole('windowMenu', { ...notes, platform: 'linux' })?.submenu)).toEqual([
      'minimize',
      'zoom',
      'close',
    ]);
  });

  test('services is an empty submenu macOS fills with the Services items', () => {
    expect(resolveRole('services', { ...notes, platform: 'macos' })?.submenu).toEqual([]);
  });
});
