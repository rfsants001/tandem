import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'node:path';
import { registerWorkflow } from './workflow-ipc.js';
import { registerLibrary } from './library-ipc.js';

let mainWindow: BrowserWindow | undefined;

// Janela única, renderer sem Node: tudo que toca disco ou rede passa pelo preload via IPC.
function createWindow(): void {
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    title: 'Tandem',
    icon: path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'build'), 'tandem.ico'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;
  win.once('closed', () => { mainWindow = undefined; });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  const library = registerLibrary(win);
  const busy = registerWorkflow(win, (id) => library.getGameDirectory(id));
  let closing: NodeJS.Timeout | undefined;
  const waitForSave = (event: Electron.Event) => {
    if (!busy()) return;
    event.preventDefault();
    win.hide();
    closing ??= setInterval(() => {
      if (!busy()) app.quit();
    }, 500);
  };
  const cancelClose = () => { clearInterval(closing); closing = undefined; };
  win.on('close', waitForSave);
  app.on('before-quit', waitForSave);
  win.on('show', cancelClose);
  win.once('closed', () => {
    cancelClose();
    app.off('before-quit', waitForSave);
  });
  void win.loadFile(path.join(__dirname, '../../renderer/index.html'));
}

ipcMain.handle('tandem:info', () => ({
  version: app.getVersion(),
  platform: process.platform,
}));

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.show();
    mainWindow?.focus();
  });
  app.whenReady().then(createWindow);
} else app.quit();
app.on('window-all-closed', () => app.quit());
