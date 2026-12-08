import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'node:path';

// Janela única, renderer sem Node: tudo que toca disco ou rede passa pelo preload via IPC.
function createWindow(): void {
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    title: 'Tandem',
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
  void win.loadFile(path.join(__dirname, '../../renderer/index.html'));
}

ipcMain.handle('tandem:info', () => ({
  version: app.getVersion(),
  platform: process.platform,
}));

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
