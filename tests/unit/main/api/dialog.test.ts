import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../../src/common/platform';
import type { BrowserWindow } from '../../../../src/main/api/browser-window';
import { dialog, setDialogBackendForTesting } from '../../../../src/main/api/dialog';
import { normalizeAccessKey } from '../../../../src/main/api/dialog-options';
import { setWindowResolverForTesting } from '../../../../src/main/api/menu-popup';
import type {
  DialogBackend,
  MessageBoxResult,
  MessageBoxSpec,
  OpenDialogSpec,
  SaveDialogSpec,
} from '../../../../src/main/platform/services';
import { settled } from '../../../helpers/settled';

/** A backend that never shows anything, to spread under the one method a test replaces. */
const syncOnly: DialogBackend = {
  showMessageBox: () => ({ response: 0, checkboxChecked: false }),
  showOpenDialog: () => [],
  showSaveDialog: () => '',
  showMessageBoxSync: () => 0,
  showOpenDialogSync: () => [],
  showSaveDialogSync: () => '',
};

let lastMessageBox: MessageBoxSpec | undefined;
let lastOpen: OpenDialogSpec | undefined;
let lastSave: SaveDialogSpec | undefined;
let messageBoxResult = 0;
let openResult: string[] = [];
let saveResult = '';

beforeEach(() => {
  lastMessageBox = undefined;
  lastOpen = undefined;
  lastSave = undefined;
  messageBoxResult = 0;
  openResult = [];
  saveResult = '';
  const showMessageBox = (spec: MessageBoxSpec): MessageBoxResult => {
    lastMessageBox = spec;
    return { response: messageBoxResult, checkboxChecked: spec.checkboxChecked === true };
  };
  const showOpenDialog = (spec: OpenDialogSpec): string[] => {
    lastOpen = spec;
    return openResult;
  };
  const showSaveDialog = (spec: SaveDialogSpec): string => {
    lastSave = spec;
    return saveResult;
  };
  setDialogBackendForTesting({
    showMessageBox,
    showOpenDialog,
    showSaveDialog,
    showMessageBoxSync: (spec) => showMessageBox(spec).response,
    showOpenDialogSync: showOpenDialog,
    showSaveDialogSync: showSaveDialog,
  });
});

afterEach(() => {
  setDialogBackendForTesting(undefined);
});

describe('dialog.showMessageBox', () => {
  test('defaults detail to empty, buttons to [OK], no default button, checkbox or window', async () => {
    await dialog.showMessageBox({ message: 'Hello' });
    expect(lastMessageBox).toEqual({
      message: 'Hello',
      detail: '',
      buttons: ['OK'],
      defaultId: -1,
      cancelId: 0,
      title: '',
      checkboxLabel: '',
      checkboxChecked: false,
      textWidth: 0,
      noLink: false,
      parentWindow: 0n,
    });
  });

  test('passes message, detail and buttons through', async () => {
    await dialog.showMessageBox({ message: 'm', detail: 'd', buttons: ['Yes', 'No'] });
    expect(lastMessageBox).toMatchObject({ message: 'm', detail: 'd', buttons: ['Yes', 'No'] });
  });

  test('returns the clicked button index as response, with no checkbox checked', async () => {
    messageBoxResult = 1;
    expect(await dialog.showMessageBox({ message: 'm' })).toEqual({
      response: 1,
      checkboxChecked: false,
    });
  });

  test('an explicit defaultId and cancelId reach the backend, so Return can be the safe button', async () => {
    await dialog.showMessageBox({
      message: 'Delete 120 files permanently?',
      buttons: ['Delete', 'Keep'],
      defaultId: 1,
      cancelId: 1,
    });
    expect(lastMessageBox).toMatchObject({ defaultId: 1, cancelId: 1 });
  });

  test("cancelId defaults to Electron's: the first 'cancel' or 'no' label, case-insensitively", async () => {
    await dialog.showMessageBox({ message: 'm', buttons: ['Save', "Don't Save", 'CANCEL'] });
    expect(lastMessageBox?.cancelId).toBe(2);
    await dialog.showMessageBox({ message: 'm', buttons: ['Yes', 'No'] });
    expect(lastMessageBox?.cancelId).toBe(1);
  });

  test('without a cancel label, cancelId is 1 when defaultId is 0, else 0', async () => {
    await dialog.showMessageBox({ message: 'm', buttons: ['Save', 'Discard'], defaultId: 0 });
    expect(lastMessageBox?.cancelId).toBe(1);
    await dialog.showMessageBox({ message: 'm', buttons: ['Save', 'Discard'] });
    expect(lastMessageBox?.cancelId).toBe(0);
  });

  test('forwards the severity type to the backend', async () => {
    await dialog.showMessageBox({ message: 'm', type: 'warning' });
    expect(lastMessageBox?.type).toBe('warning');
  });

  test('omits type when not provided', async () => {
    await dialog.showMessageBox({ message: 'm' });
    expect(lastMessageBox?.type).toBeUndefined();
  });

  test("passes Electron's checkbox, title, width and link options to the backend", async () => {
    const result = await dialog.showMessageBox({
      message: 'm',
      title: 'Title',
      checkboxLabel: "Don't ask again",
      checkboxChecked: true,
      textWidth: 300,
      noLink: true,
    });
    expect(lastMessageBox).toMatchObject({
      title: 'Title',
      checkboxLabel: "Don't ask again",
      checkboxChecked: true,
      textWidth: 300,
      noLink: true,
    });
    expect(result.checkboxChecked).toBe(true);
  });

  test('rejects checkboxChecked without a checkboxLabel, as Electron does', async () => {
    expect(await settled(dialog.showMessageBox({ message: 'm', checkboxChecked: true }))).toThrow(
      TypeError,
    );
  });

  test('a signal aborted before the call answers with cancelId and shows nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await dialog.showMessageBox({
      message: 'm',
      buttons: ['Save', 'Cancel'],
      signal: controller.signal,
    });
    expect(result).toEqual({ response: 1, checkboxChecked: false });
    expect(lastMessageBox).toBeUndefined();
  });

  test("normalizeAccessKeys rewrites the button labels for this OS's access keys", async () => {
    await dialog.showMessageBox({ message: 'm', buttons: ['&Save'], normalizeAccessKeys: true });
    expect(lastMessageBox?.buttons).toEqual([normalizeAccessKey('&Save', currentPlatform())]);
  });
});

describe('normalizeAccessKey', () => {
  test("macOS drops a single '&' and keeps '&&' as one", () => {
    expect(normalizeAccessKey('&Save && Quit', 'macos')).toBe('Save & Quit');
  });

  test("Linux escapes '_' and turns '&' into GTK's '_' mnemonic", () => {
    expect(normalizeAccessKey('&Save_as && Quit', 'linux')).toBe('_Save__as & Quit');
  });

  test('Windows keeps the label as written', () => {
    expect(normalizeAccessKey('&Save', 'windows')).toBe('&Save');
  });
});

describe('dialog.showOpenDialog', () => {
  test('defaults to a single-file picker', async () => {
    await dialog.showOpenDialog();
    expect(lastOpen).toEqual({
      title: '',
      buttonLabel: '',
      message: '',
      parentWindow: 0n,
      canChooseFiles: true,
      canChooseDirectories: false,
      allowsMultipleSelection: false,
      canCreateDirectories: false,
      showHiddenFiles: false,
      noResolveAliases: false,
      treatPackageAsDirectory: false,
      promptToCreate: false,
      dontAddToRecent: false,
      defaultPath: '',
      extensions: [],
    });
  });

  test("maps Electron's properties and labels to the panel spec", async () => {
    await dialog.showOpenDialog({
      title: 'Import',
      buttonLabel: 'Import',
      message: 'Pick a folder',
      properties: [
        'openDirectory',
        'multiSelections',
        'createDirectory',
        'showHiddenFiles',
        'noResolveAliases',
        'treatPackageAsDirectory',
      ],
      defaultPath: '/Volumes',
    });
    expect(lastOpen).toMatchObject({
      title: 'Import',
      buttonLabel: 'Import',
      message: 'Pick a folder',
      canChooseFiles: false,
      canChooseDirectories: true,
      allowsMultipleSelection: true,
      canCreateDirectories: true,
      showHiddenFiles: true,
      noResolveAliases: true,
      treatPackageAsDirectory: true,
      defaultPath: '/Volumes',
    });
  });

  test('flattens filters into the deduped union of their extensions', async () => {
    await dialog.showOpenDialog({
      filters: [
        { name: 'Images', extensions: ['png', 'jpg'] },
        { name: 'Web', extensions: ['png', 'webp'] },
      ],
    });
    expect(lastOpen?.extensions).toEqual(['png', 'jpg', 'webp']);
  });

  test("an 'All Files' (*) filter lets every file be picked", async () => {
    await dialog.showOpenDialog({
      filters: [
        { name: 'Images', extensions: ['png', 'jpg'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    expect(lastOpen?.extensions).toEqual([]);
  });

  test('reports canceled when no paths are returned', async () => {
    openResult = [];
    expect(await dialog.showOpenDialog()).toEqual({ canceled: true, filePaths: [] });
  });

  test('reports the chosen paths when not canceled', async () => {
    openResult = ['/a.txt', '/b.txt'];
    expect(await dialog.showOpenDialog()).toEqual({
      canceled: false,
      filePaths: ['/a.txt', '/b.txt'],
    });
  });
});

describe('dialog.showSaveDialog', () => {
  test('passes the default path as the default name, with the tags field shown', async () => {
    await dialog.showSaveDialog({ defaultPath: 'notes.md' });
    expect(lastSave).toEqual({
      title: '',
      buttonLabel: '',
      message: '',
      parentWindow: 0n,
      defaultName: 'notes.md',
      extensions: [],
      nameFieldLabel: '',
      showsTagField: true,
      canCreateDirectories: false,
      showHiddenFiles: false,
      treatPackageAsDirectory: false,
      showOverwriteConfirmation: false,
      dontAddToRecent: false,
    });
  });

  test("maps Electron's save options and properties to the panel spec", async () => {
    await dialog.showSaveDialog({
      title: 'Export',
      buttonLabel: 'Export',
      nameFieldLabel: 'Export as:',
      showsTagField: false,
      properties: ['showHiddenFiles', 'createDirectory', 'showOverwriteConfirmation'],
    });
    expect(lastSave).toMatchObject({
      title: 'Export',
      buttonLabel: 'Export',
      nameFieldLabel: 'Export as:',
      showsTagField: false,
      showHiddenFiles: true,
      canCreateDirectories: true,
      showOverwriteConfirmation: true,
    });
  });

  test('forwards filter extensions', async () => {
    await dialog.showSaveDialog({ filters: [{ name: 'Markdown', extensions: ['md'] }] });
    expect(lastSave?.extensions).toEqual(['md']);
  });

  test('reports canceled when no path is returned', async () => {
    saveResult = '';
    expect(await dialog.showSaveDialog()).toEqual({ canceled: true, filePath: '' });
  });

  test('reports the chosen path when not canceled', async () => {
    saveResult = '/home/notes.md';
    expect(await dialog.showSaveDialog()).toEqual({ canceled: false, filePath: '/home/notes.md' });
  });
});

describe("Electron's optional window first argument", () => {
  const win = {} as BrowserWindow;

  afterEach(() => setWindowResolverForTesting(undefined));

  test("hands the backend the window's native handle, so macOS can attach a sheet", async () => {
    setWindowResolverForTesting({
      focused: () => undefined,
      mostRecent: () => undefined,
      resolve: (window) =>
        window === win
          ? { popupMenu: () => undefined, closePopupMenu: () => undefined, nativeHandle: () => 42n }
          : undefined,
      focusedWindow: () => undefined,
    });
    await dialog.showMessageBox(win, { message: 'Discard?' });
    expect(lastMessageBox?.parentWindow).toBe(42n);
    await dialog.showOpenDialog(win, {});
    expect(lastOpen?.parentWindow).toBe(42n);
    dialog.showSaveDialogSync(win, {});
    expect(lastSave?.parentWindow).toBe(42n);
  });

  test('showMessageBox(window, options) reads the options', async () => {
    await dialog.showMessageBox(win, { message: 'Discard?', buttons: ['Discard', 'Cancel'] });
    expect(lastMessageBox).toMatchObject({ message: 'Discard?', buttons: ['Discard', 'Cancel'] });
  });

  test('showOpenDialog(window, options) reads the options', async () => {
    await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    expect(lastOpen?.canChooseDirectories).toBe(true);
  });

  test('showSaveDialog(window, options) reads the options', async () => {
    await dialog.showSaveDialog(win, { defaultPath: 'notes.md' });
    expect(lastSave?.defaultName).toBe('notes.md');
  });
});

describe('dialog *Sync variants (a close listener can only veto synchronously)', () => {
  const win = {} as BrowserWindow;

  test('showMessageBoxSync returns the clicked index itself, not a Promise', () => {
    messageBoxResult = 1;
    const response = dialog.showMessageBoxSync(win, {
      message: 'Discard unsaved changes?',
      buttons: ['Discard', 'Cancel'],
    });
    expect(response).toBe(1);
    expect(lastMessageBox).toMatchObject({ buttons: ['Discard', 'Cancel'], cancelId: 1 });
  });

  test('showOpenDialogSync returns the chosen paths, or undefined when canceled', () => {
    openResult = ['/a.txt'];
    expect(dialog.showOpenDialogSync({ properties: ['openFile', 'multiSelections'] })).toEqual([
      '/a.txt',
    ]);
    expect(lastOpen?.allowsMultipleSelection).toBe(true);
    openResult = [];
    expect(dialog.showOpenDialogSync()).toBeUndefined();
  });

  test("showSaveDialogSync returns the chosen path, or '' when canceled", () => {
    saveResult = '/home/notes.md';
    expect(dialog.showSaveDialogSync(win, { defaultPath: 'notes.md' })).toBe('/home/notes.md');
    expect(lastSave?.defaultName).toBe('notes.md');
    saveResult = '';
    expect(dialog.showSaveDialogSync()).toBe('');
  });
});

describe('dialog.showErrorBox', () => {
  test('routes the title and content through an error-styled message box', () => {
    dialog.showErrorBox('Boom', 'Something failed');
    expect(lastMessageBox).toMatchObject({
      message: 'Boom',
      detail: 'Something failed',
      buttons: ['OK'],
      type: 'error',
    });
  });
});

describe('dialog.showErrorBox on a rejecting backend', () => {
  test('leaves no unhandled rejection behind', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    setDialogBackendForTesting({
      ...syncOnly,
      showMessageBox: () => Promise.reject(new Error('alert failed to start')),
    });
    dialog.showErrorBox('Boom', 'Something failed');
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
  });

  test('does not throw when the backend throws at once', () => {
    setDialogBackendForTesting({
      ...syncOnly,
      showMessageBox: () => {
        throw new Error('GtkAlertDialog is missing');
      },
    });
    expect(() => dialog.showErrorBox('Boom', 'Something failed')).not.toThrow();
  });
});

describe('async DialogBackend (Promise-returning, e.g. Linux GTK)', () => {
  test('flattens a Promise from showMessageBox without double-wrapping', async () => {
    const asyncBackend: DialogBackend = {
      ...syncOnly,
      showMessageBox: () => Promise.resolve({ response: 2, checkboxChecked: false }),
      showOpenDialog: () => Promise.resolve([]),
      showSaveDialog: () => Promise.resolve(''),
    };
    setDialogBackendForTesting(asyncBackend);
    expect(await dialog.showMessageBox({ message: 'm' })).toEqual({
      response: 2,
      checkboxChecked: false,
    });
  });

  test('flattens a Promise<string[]> from showOpenDialog', async () => {
    const asyncBackend: DialogBackend = {
      ...syncOnly,
      showOpenDialog: () => Promise.resolve(['/picked.txt']),
      showSaveDialog: () => Promise.resolve(''),
    };
    setDialogBackendForTesting(asyncBackend);
    expect(await dialog.showOpenDialog()).toEqual({
      canceled: false,
      filePaths: ['/picked.txt'],
    });
  });

  test('flattens a Promise<string> from showSaveDialog', async () => {
    const asyncBackend: DialogBackend = {
      ...syncOnly,
      showSaveDialog: () => Promise.resolve('/out.md'),
    };
    setDialogBackendForTesting(asyncBackend);
    expect(await dialog.showSaveDialog()).toEqual({ canceled: false, filePath: '/out.md' });
  });
});
