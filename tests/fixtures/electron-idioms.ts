// Compile-only: idiomatic Electron app code (electron-vite's template, the Electron docs) that
// must type-check against bunmaska after the dependency swap. Never run; `tsc --noEmit` is the test.
import { join } from 'node:path';
import electron, {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  type OpenDialogReturnValue,
  type Point,
  protocol,
  type Rectangle,
  session,
  shell,
  systemPreferences,
  type Tray,
} from '../../src';
import { contextBridge, ipcRenderer } from '../../src/renderer';

export const createWindow = (): BrowserWindow => {
  const options: BrowserWindowConstructorOptions = {
    width: 900,
    height: 670,
    show: false,
    autoHideMenuBar: true,
    icon: join(__dirname, 'icon.png'),
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  };
  const win = new BrowserWindow(options);
  win.on('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url);
    return { action: 'deny' };
  });
  return win;
};

ipcMain.handle('add', (_event, a: number, b: number) => a + b);

protocol.handle(
  'app',
  async (request) =>
    new Response(`<p>${new URL(request.url).pathname}</p>`, {
      headers: { 'content-type': 'text/html' },
    }),
);
ipcMain.on('rename', (event, name: string) => event.reply('renamed', name.toUpperCase()));

const template: MenuItemConstructorOptions[] = [
  { role: 'appMenu' },
  {
    label: 'View',
    submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }],
  },
  {
    label: 'Debug',
    visible: process.env['NODE_ENV'] === 'development',
    submenu: [{ label: 'Inspect', click: (_item, window) => window?.webContents.openDevTools() }],
  },
];

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
void app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === 'notifications'),
  );
  createWindow();
});

export const openFiles = async (): Promise<string[]> => {
  const result: OpenDialogReturnValue = await dialog.showOpenDialog({ properties: ['openFile'] });
  return result.filePaths;
};

export const guardUnsavedChanges = (win: BrowserWindow): void => {
  win.on('close', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      message: 'Discard unsaved changes?',
      buttons: ['Discard', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice === 1) {
      event.preventDefault();
    }
  });
};

export const exportReport = async (win: BrowserWindow): Promise<string | undefined> => {
  const { canceled, filePath, bookmark } = await dialog.showSaveDialog(win, {
    title: 'Export report',
    buttonLabel: 'Export',
    message: 'Choose where to save the report',
    nameFieldLabel: 'Export as:',
    showsTagField: false,
    defaultPath: 'report.pdf',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
    properties: ['createDirectory', 'showHiddenFiles', 'showOverwriteConfirmation'],
  });
  return canceled ? bookmark : filePath;
};

export const importFolder = (win: BrowserWindow): string[] | undefined =>
  dialog.showOpenDialogSync(win, {
    title: 'Import',
    buttonLabel: 'Import',
    message: 'Pick a folder',
    properties: ['openDirectory', 'showHiddenFiles', 'treatPackageAsDirectory', 'dontAddToRecent'],
    securityScopedBookmarks: false,
  });

export const confirmQuit = async (win: BrowserWindow): Promise<boolean> => {
  const { response, checkboxChecked } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Quit',
    message: 'Quit now?',
    detail: 'Unsaved work is lost.',
    buttons: ['&Quit', '&Cancel'],
    normalizeAccessKeys: true,
    checkboxLabel: "Don't ask again",
    checkboxChecked: false,
    icon: join(__dirname, 'icon.png'),
    textWidth: 300,
    noLink: true,
    signal: AbortSignal.timeout(10_000),
  });
  return response === 0 && !checkboxChecked;
};

export const placeUnder = (tray: Tray, win: BrowserWindow): void => {
  tray.on('click', (_event, bounds: Rectangle, position: Point) =>
    win.setPosition(Math.min(bounds.x, position.x), bounds.y + bounds.height),
  );
};

export const askForMicrophone = async (): Promise<boolean> => {
  if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') {
    return true;
  }
  const dark = systemPreferences.getUserDefault('AppleInterfaceStyle', 'string') === 'Dark';
  const accent: string = systemPreferences.getAccentColor();
  return (
    systemPreferences.isTrustedAccessibilityClient(false) ||
    (dark && accent.length === 8) ||
    systemPreferences.askForMediaAccess('microphone')
  );
};

// The preload side.
export const exposeApi = (): void => {
  contextBridge.exposeInMainWorld('api', {
    add: (a: number, b: number): Promise<number> => ipcRenderer.invoke('add', a, b),
    onProgress: (callback: (value: number) => void) =>
      ipcRenderer.on('progress', (_event, value: number) => callback(value)),
  });
};

export const defaultImport = electron.app;
