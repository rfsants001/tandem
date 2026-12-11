import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'node:path';
import { registerWorkflow } from './workflow-ipc.js';
import { registerLibrary } from './library-ipc.js';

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
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  const library = registerLibrary(win);
  registerWorkflow(win, (id) => library.getGameDirectory(id));
  void win.loadFile(path.join(__dirname, '../../renderer/index.html'));
}

ipcMain.handle('tandem:info', () => ({
  version: app.getVersion(),
  platform: process.platform,
}));

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
