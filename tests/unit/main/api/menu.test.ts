import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { BrowserWindow } from '../../../../src/main/api/browser-window';
import {
  installDefaultApplicationMenu,
  Menu,
  MenuItem,
  realizeMenu,
  resetApplicationMenuForTesting,
  setMenuRealizerForTesting,
} from '../../../../src/main/api/menu';
import {
  type PopupTarget,
  resolvePopupTarget,
  setWindowResolverForTesting,
} from '../../../../src/main/api/menu-popup';
import { type AppHooks, installAppHooks } from '../../../../src/main/api/menu-roles';
import type { MenuRealizer, NativeMenuItemSpec } from '../../../../src/main/platform/services';

let realized: ReadonlyArray<NativeMenuItemSpec> | undefined;
let installed = 0;
let lastInstalledHandle: bigint | null | undefined;
let quits = 0;
let abouts = 0;
let appHooksBefore: AppHooks | undefined;

beforeEach(() => {
  realized = undefined;
  installed = 0;
  lastInstalledHandle = undefined;
  quits = 0;
  abouts = 0;
  appHooksBefore = installAppHooks({
    quit: () => {
      quits += 1;
    },
    showAboutPanel: () => {
      abouts += 1;
    },
    name: () => 'Notes',
  });
  const fake: MenuRealizer = {
    realize: (items) => {
      realized = items;
      return 1n;
    },
    setApplicationMenu: (handle) => {
      installed += 1;
      lastInstalledHandle = handle;
    },
  };
  setMenuRealizerForTesting(fake);
  resetApplicationMenuForTesting();
});

afterEach(() => {
  setMenuRealizerForTesting(undefined);
  resetApplicationMenuForTesting();
  installAppHooks(appHooksBefore);
});

describe('the app roles', () => {
  test('quit and about run app.quit and showAboutPanel where the OS has no native command', () => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ label: 'File', submenu: [{ role: 'about' }, { role: 'quit' }] }]),
    );
    const [about, quit] = realized?.[0]?.submenu ?? [];
    expect([about?.role, quit?.role]).toEqual(['about', 'quit']);
    about?.onClick?.();
    quit?.onClick?.();
    expect([abouts, quits]).toEqual([1, 1]);
  });
});

describe('the view roles (Electron runs them in JS on every OS)', () => {
  const focusedPage = (): { calls: string[]; zoom: number } => {
    const page = {
      calls: [] as string[],
      zoom: 1,
    };
    const webContents = {
      reload: () => page.calls.push('reload'),
      reloadIgnoringCache: () => page.calls.push('reloadIgnoringCache'),
      toggleDevTools: () => page.calls.push('toggleDevTools'),
      getZoomLevel: () => page.zoom,
      setZoomLevel: (level: number) => {
        page.zoom = level;
        page.calls.push(`zoom ${level}`);
      },
    };
    setWindowResolverForTesting({
      focused: () => undefined,
      mostRecent: () => undefined,
      resolve: () => undefined,
      focusedWindow: () => ({ webContents }) as unknown as BrowserWindow,
    });
    return page;
  };

  afterEach(() => setWindowResolverForTesting(undefined));

  test('reload, devtools and the zoom roles act on the focused page', () => {
    const page = focusedPage();
    realizeMenu(Menu.buildFromTemplate([{ role: 'viewMenu' }]));
    const items = (realized?.[0]?.submenu ?? []).filter((spec) => spec.type !== 'separator');
    for (const item of items.slice(0, -1)) {
      item.onClick?.();
    }
    expect(page.calls).toEqual([
      'reload',
      'reloadIgnoringCache',
      'toggleDevTools',
      'zoom 0',
      'zoom 0.5',
      'zoom 0',
    ]);
  });

  test("with no focused window the role runs the item's click instead, as in Electron", () => {
    setWindowResolverForTesting({
      focused: () => undefined,
      mostRecent: () => undefined,
      resolve: () => undefined,
      focusedWindow: () => undefined,
    });
    let clicked = 0;
    realizeMenu(Menu.buildFromTemplate([{ role: 'reload', click: () => (clicked += 1) }]));
    realized?.[0]?.onClick?.();
    expect(clicked).toBe(1);
  });
});

describe('MenuItem', () => {
  test('defaults type to normal when no submenu', () => {
    expect(new MenuItem({ label: 'X' }).type).toBe('normal');
  });

  test('infers submenu type from a submenu array', () => {
    const item = new MenuItem({ label: 'File', submenu: [{ label: 'New' }] });
    expect(item.type).toBe('submenu');
    expect(item.submenu?.items).toHaveLength(1);
  });

  test('defaults enabled to true', () => {
    expect(new MenuItem({ label: 'X' }).enabled).toBe(true);
  });

  test('honours enabled: false', () => {
    expect(new MenuItem({ label: 'X', enabled: false }).enabled).toBe(false);
  });

  test('defaults checked to false and honours checked: true', () => {
    expect(new MenuItem({ label: 'X' }).checked).toBe(false);
    expect(new MenuItem({ label: 'X', type: 'checkbox', checked: true }).checked).toBe(true);
  });
});

describe('Menu checkbox/radio items', () => {
  test('a checkbox item realizes with its type, checked state, and click', () => {
    const menu = Menu.buildFromTemplate([
      { label: 'Wrap', type: 'checkbox', checked: true, click: () => undefined },
    ]);
    realizeMenu(menu);
    expect(realized?.[0]).toMatchObject({ label: 'Wrap', type: 'checkbox', checked: true });
    expect(typeof realized?.[0]?.onClick).toBe('function');
  });

  test('a radio item realizes with type radio', () => {
    const menu = Menu.buildFromTemplate([
      { label: 'Left', type: 'radio', checked: false, click: () => undefined },
    ]);
    realizeMenu(menu);
    expect(realized?.[0]).toMatchObject({ type: 'radio', checked: false });
  });

  test('clicking a checkbox flips checked before click sees the item', () => {
    let seen: boolean | undefined;
    const menu = Menu.buildFromTemplate([
      { label: 'Wrap', type: 'checkbox', checked: true, click: (item) => (seen = item.checked) },
    ]);
    realizeMenu(menu);
    realized?.[0]?.onClick?.();
    expect(seen).toBe(false);
    expect(menu.items[0]?.checked).toBe(false);
  });

  test("a realizer reads a radio group's live check marks after a click", () => {
    const menu = Menu.buildFromTemplate([
      { label: 'A', type: 'radio', checked: true },
      { label: 'B', type: 'radio' },
    ]);
    realizeMenu(menu);
    realized?.[1]?.onClick?.();
    expect(realized?.map((spec) => spec.isChecked?.())).toEqual([false, true]);
  });

  test('clicking a radio checks it and clears the rest of its separator-bounded group', () => {
    const menu = Menu.buildFromTemplate([
      { label: 'A', type: 'radio', checked: true },
      { label: 'B', type: 'radio' },
      { type: 'separator' },
      { label: 'C', type: 'radio', checked: true },
    ]);
    realizeMenu(menu);
    realized?.[1]?.onClick?.();
    expect(menu.items.map((i) => i.checked)).toEqual([false, true, false, true]);
  });
});

describe('MenuItem visible', () => {
  test('an item with visible false reaches the realizers marked hidden, never shown as visible', () => {
    realizeMenu(
      Menu.buildFromTemplate([
        { label: 'Shown' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', visible: false, click: () => undefined },
        { type: 'separator', visible: false },
      ]),
    );
    expect(realized?.map((spec) => spec.visible)).toEqual([undefined, false, false]);
    expect(realized?.[1]?.accelerator).toBe('CmdOrCtrl+=');
  });
});

describe('MenuItem roles', () => {
  test('a role fills the default label and accelerator', () => {
    const copy = new MenuItem({ role: 'copy' });
    expect(copy.role).toBe('copy');
    expect(copy.label).toBe('Copy');
    expect(copy.accelerator).toBe('CommandOrControl+C');
    expect(copy.type).toBe('normal');
  });

  test('an unknown role gives a plain item with an empty label, as in Electron', () => {
    realizeMenu(Menu.buildFromTemplate([{ role: 'notARole' as never }]));
    expect(realized?.[0]).toMatchObject({ label: '', type: 'normal' });
    expect(realized?.[0]?.role).toBeUndefined();
  });

  test("Electron's default template gets real items, never raw role names", () => {
    realizeMenu(
      Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'fileMenu' },
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
        { role: 'help', submenu: [{ label: 'Learn More' }] },
      ]),
    );
    expect(realized?.map((spec) => spec.label)).toEqual([
      'Notes',
      'File',
      'Edit',
      'View',
      'Window',
      'Help',
    ]);
    const labels = (realized ?? []).flatMap((spec) => spec.submenu ?? []).map((s) => s.label);
    expect(labels.filter((label) => /^[a-z]+[A-Z]/.test(label))).toEqual([]);
    expect(realized?.[0]?.submenu?.at(-1)?.role).toBe('quit');
  });

  test('roles match case-insensitively, as in Electron', () => {
    expect(new MenuItem({ role: 'selectall' as never }).role).toBe('selectAll');
    expect(new MenuItem({ role: 'editmenu' as never }).label).toBe('Edit');
  });

  test('an app-supplied label/accelerator overrides the role defaults', () => {
    const item = new MenuItem({
      role: 'copy',
      label: 'Copy Selection',
      accelerator: 'CmdOrCtrl+Shift+C',
    });
    expect(item.label).toBe('Copy Selection');
    expect(item.accelerator).toBe('CmdOrCtrl+Shift+C');
  });
});

describe('Menu macro roles', () => {
  test('editMenu expands into a labeled submenu of standard edit items', () => {
    const item = new MenuItem({ role: 'editMenu' });
    expect(item.label).toBe('Edit');
    expect(item.type).toBe('submenu');
    expect(item.role).toBe('editMenu');
    const roles = item.submenu?.items.map((i) => i.role ?? i.type);
    expect(roles?.slice(0, 6)).toEqual(['undo', 'redo', 'separator', 'cut', 'copy', 'paste']);
  });

  test('windowMenu keeps its role on the submenu spec, for the macOS Window menu', () => {
    realizeMenu(Menu.buildFromTemplate([{ role: 'windowMenu' }]));
    expect(realized?.[0]).toMatchObject({ label: 'Window', type: 'submenu', role: 'windowMenu' });
    expect(realized?.[0]?.submenu?.slice(0, 2).map((spec) => spec.role)).toEqual([
      'minimize',
      'zoom',
    ]);
  });

  test('a macro role keeps an explicitly supplied submenu', () => {
    const item = new MenuItem({ role: 'editMenu', submenu: [{ label: 'Mine' }] });
    expect(item.submenu?.items.map((i) => i.label)).toEqual(['Mine']);
  });

  test('a macro role accepts a custom label', () => {
    expect(new MenuItem({ role: 'editMenu', label: 'Edit…' }).label).toBe('Edit…');
  });
});

describe('Menu role realization spec', () => {
  test('a role item realizes with its role and no onClick', () => {
    const menu = Menu.buildFromTemplate([{ role: 'copy' }]);
    realizeMenu(menu);
    expect(realized?.[0]).toMatchObject({ role: 'copy', label: 'Copy' });
    expect(realized?.[0]?.onClick).toBeUndefined();
  });

  test("a role with a click keeps the role's native action in its spec", () => {
    const menu = Menu.buildFromTemplate([{ role: 'paste', click: () => undefined }]);
    realizeMenu(menu);
    expect(realized?.[0]).toMatchObject({ role: 'paste', editingCommand: 'Paste' });
  });

  test("a role's default accelerator reaches the spec as written", () => {
    realizeMenu(Menu.buildFromTemplate([{ role: 'undo' }, { role: 'redo' }]));
    expect(realized?.map((spec) => spec.accelerator)).toEqual([
      'CommandOrControl+Z',
      // Electron's redo is Ctrl+Y on Windows.
      process.platform === 'win32' ? 'Control+Y' : 'Shift+CommandOrControl+Z',
    ]);
  });

  test('a role without an accelerator (delete) carries none', () => {
    realizeMenu(Menu.buildFromTemplate([{ role: 'delete' }]));
    expect(realized?.[0]?.role).toBe('delete');
    expect(realized?.[0]?.accelerator).toBeUndefined();
  });
});

describe('Menu.insert / getMenuItemById', () => {
  test('insert places an item at the given position (clamped)', () => {
    const menu = Menu.buildFromTemplate([{ label: 'A' }, { label: 'C' }]);
    menu.insert(1, new MenuItem({ label: 'B' }));
    menu.insert(99, new MenuItem({ label: 'D' }));
    menu.insert(-5, new MenuItem({ label: '0' }));
    expect(menu.items.map((i) => i.label)).toEqual(['0', 'A', 'B', 'C', 'D']);
  });

  test('getMenuItemById finds an item by id, including inside submenus', () => {
    const menu = Menu.buildFromTemplate([
      { label: 'File', submenu: [{ label: 'Open', id: 'open' }] },
      { label: 'X', id: 'x' },
    ]);
    expect(menu.getMenuItemById('open')?.label).toBe('Open');
    expect(menu.getMenuItemById('x')?.label).toBe('X');
    expect(menu.getMenuItemById('missing')).toBeNull();
  });
});

describe('Menu.popup target resolution', () => {
  const makeTarget = (): { target: PopupTarget; calls: Array<{ fn: string; args: unknown[] }> } => {
    const calls: Array<{ fn: string; args: unknown[] }> = [];
    return {
      calls,
      target: {
        popupMenu: (h, x, y) => calls.push({ fn: 'popupMenu', args: [h, x, y] }),
        closePopupMenu: () => calls.push({ fn: 'closePopupMenu', args: [] }),
      },
    };
  };

  afterEach(() => setWindowResolverForTesting(undefined));

  test('uses the explicit window option and forwards the realized handle + coords', () => {
    const { target, calls } = makeTarget();
    const sentinel = {} as BrowserWindow;
    setWindowResolverForTesting({
      focused: () => undefined,
      mostRecent: () => undefined,
      resolve: (w) => (w === sentinel ? target : undefined),
      focusedWindow: () => undefined,
    });
    Menu.buildFromTemplate([{ label: 'Cut' }]).popup({ window: sentinel, x: 12, y: 34 });
    expect(calls).toEqual([{ fn: 'popupMenu', args: [1n, 12, 34] }]);
  });

  test('falls back to focused (then most-recent); x/y default to 0', () => {
    const focused = makeTarget();
    setWindowResolverForTesting({
      focused: () => focused.target,
      mostRecent: () => undefined,
      resolve: () => undefined,
      focusedWindow: () => undefined,
    });
    Menu.buildFromTemplate([{ label: 'X' }]).popup();
    expect(focused.calls[0]?.fn).toBe('popupMenu');
    expect(focused.calls[0]?.args.slice(1)).toEqual([0, 0]);
  });

  test('throws when no window option and no open window', () => {
    setWindowResolverForTesting({
      focused: () => undefined,
      mostRecent: () => undefined,
      resolve: () => undefined,
      focusedWindow: () => undefined,
    });
    expect(() => Menu.buildFromTemplate([{ label: 'X' }]).popup()).toThrow(/no open window/);
  });

  test('resolvePopupTarget throws when the given window is unknown', () => {
    expect(() =>
      resolvePopupTarget(
        { window: {} as BrowserWindow },
        {
          focused: () => undefined,
          mostRecent: () => undefined,
          resolve: () => undefined,
          focusedWindow: () => undefined,
        },
      ),
    ).toThrow(/not an open/);
  });

  test('closePopup(window) routes to that window target', () => {
    const { target, calls } = makeTarget();
    const w = {} as BrowserWindow;
    setWindowResolverForTesting({
      focused: () => undefined,
      mostRecent: () => undefined,
      resolve: (x) => (x === w ? target : undefined),
      focusedWindow: () => undefined,
    });
    Menu.buildFromTemplate([{ label: 'X' }]).closePopup(w);
    expect(calls).toEqual([{ fn: 'closePopupMenu', args: [] }]);
  });
});

describe('Menu.buildFromTemplate', () => {
  test('creates a MenuItem per template entry, in order', () => {
    const menu = Menu.buildFromTemplate([{ label: 'A' }, { label: 'B' }]);
    expect(menu.items.map((i) => i.label)).toEqual(['A', 'B']);
  });

  test('append adds to the end', () => {
    const menu = new Menu();
    menu.append(new MenuItem({ label: 'A' }));
    menu.append(new MenuItem({ label: 'B' }));
    expect(menu.items.map((i) => i.label)).toEqual(['A', 'B']);
  });
});

describe('Menu realization spec', () => {
  test('setApplicationMenu realizes the tree and installs it once', () => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'App' }]));
    expect(installed).toBe(1);
    expect(realized).toHaveLength(1);
    expect(realized?.[0]?.label).toBe('App');
  });

  test('setApplicationMenu(null) reaches the realizer and clears', () => {
    // It used to update only the JS getter, leaving the native bar installed.
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'App' }]));
    Menu.setApplicationMenu(null);
    expect(installed).toBe(2);
    expect(lastInstalledHandle).toBeNull();
    expect(Menu.getApplicationMenu()).toBeNull();
  });

  test("carries an item's accelerator to the spec for each OS to parse", () => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ label: 'Quit', accelerator: 'CmdOrCtrl+Q' }]),
    );
    expect(realized?.[0]?.accelerator).toBe('CmdOrCtrl+Q');
  });

  test('click receives the item, the focused window and an event, as in Electron', () => {
    const focused = {} as BrowserWindow;
    setWindowResolverForTesting({
      focused: () => undefined,
      mostRecent: () => undefined,
      resolve: () => undefined,
      focusedWindow: () => focused,
    });
    const calls: unknown[][] = [];
    const menu = Menu.buildFromTemplate([{ label: 'Go', click: (...args) => calls.push(args) }]);
    Menu.setApplicationMenu(menu);
    realized?.[0]?.onClick?.();
    setWindowResolverForTesting(undefined);
    expect(calls).toEqual([[menu.items[0], focused, {}]]);
  });

  test('nests submenu specs', () => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ label: 'File', submenu: [{ label: 'New' }, { label: 'Open' }] }]),
    );
    expect(realized?.[0]?.type).toBe('submenu');
    expect(realized?.[0]?.submenu).toHaveLength(2);
  });

  test('separators become separator specs', () => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ type: 'separator' }]));
    expect(realized?.[0]?.type).toBe('separator');
  });
});

describe('installDefaultApplicationMenu', () => {
  test("installs Electron's App, File, Edit, View and Window menus when the app set none", () => {
    installDefaultApplicationMenu();
    expect(realized?.map((spec) => spec.label)).toEqual([
      'Notes',
      'File',
      'Edit',
      'View',
      'Window',
    ]);
    expect(realized?.[0]?.submenu?.at(-1)?.role).toBe('quit');
    expect(Menu.getApplicationMenu()).not.toBeNull();
  });

  test('leaves an app-set menu, including null, alone', () => {
    Menu.setApplicationMenu(null);
    installDefaultApplicationMenu();
    expect(installed).toBe(1);
    expect(Menu.getApplicationMenu()).toBeNull();
  });
});

describe('Menu.getApplicationMenu', () => {
  test('returns null before any menu is set', () => {
    expect(Menu.getApplicationMenu()).toBeNull();
  });

  test('returns the menu after setApplicationMenu', () => {
    const menu = Menu.buildFromTemplate([{ label: 'App' }]);
    Menu.setApplicationMenu(menu);
    expect(Menu.getApplicationMenu()).toBe(menu);
  });
});
