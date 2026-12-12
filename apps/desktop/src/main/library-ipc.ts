import { app, BrowserWindow, dialog, ipcMain, nativeImage } from 'electron';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { GameLibrary } from '../library/library-service.js';
import { findSteamRoot } from '../library/steam.js';
import { readDiscovery } from '../library/catalog.js';
import { ArtKindSchema, artworkSchema, LibraryEntrySchema, LibraryIdSchema, type ArtKind } from '../shared/library.js';

const artRequest = z.tuple([LibraryIdSchema, ArtKindSchema]);
const entryList = z.array(LibraryEntrySchema);
const maxBytes = 8 * 1024 * 1024;

async function loadImage(path: string) {
  const info = await stat(path);
  if (!info.isFile() || info.size > maxBytes) throw new Error('Escolha uma imagem PNG ou JPG de até 8 MB.');
  const bytes = await readFile(path);
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error('O arquivo selecionado não é uma imagem PNG ou JPG válida.');
  const { width, height } = image.getSize();
  const scale = Math.min(1, 1100 / width, 650 / height);
  return scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }) : image;
}

async function saveImage(path: string, png: Buffer) {
  await mkdir(dirname(path), { recursive: true });
  const pending = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(pending, png, { flag: 'wx' });
    await rename(pending, path);
  } finally {
    await rm(pending, { force: true });
  }
}

export function registerLibrary(window: BrowserWindow) {
  const userData = app.getPath('userData');
  const catalog = app.isPackaged ? join(process.resourcesPath, 'catalog') : join(app.getAppPath(), '../../games');
  const library = new GameLibrary(join(userData, 'library.json'), catalog, () => findSteamRoot(process.env.TANDEM_STEAM_ROOT));
  const artPath = (id: string, kind: ArtKind) => join(userData, 'artwork', id, kind + '.png');
  const assertSender = (event: Electron.IpcMainInvokeEvent) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Origem da solicitação inválida.');
    }
  };

  async function getArt(id: string, kind: ArtKind): Promise<string | null> {
    const source = library.getArtworkSource(id);
    if (!source) return null;
    const files = [artPath(id, kind)];
    if (source.steam) {
      const { steamRoot, appId } = source.steam;
      const cached = kind === 'cover' ? 'library_600x900' : 'library_hero';
      const cache = join(steamRoot, 'appcache', 'librarycache');
      files.push(join(cache, appId + '_' + cached + '.jpg'), join(cache, appId, cached + '.jpg'));
      if (kind === 'cover') files.push(join(cache, appId + '_header.jpg'));
    }
    for (const file of files) {
      const image = await loadImage(file).catch(() => null);
      if (image) return artworkSchema.parse(image.toDataURL());
    }
    if (kind === 'cover' && source.executable) {
      const icon = await app.getFileIcon(source.executable, { size: 'large' }).catch(() => null);
      if (icon && !icon.isEmpty()) return artworkSchema.parse(icon.toDataURL());
    }
    return null;
  }

  ipcMain.handle('tandem:library.list', async (event, ...args) => {
    assertSender(event);
    z.tuple([]).parse(args);
    return entryList.parse(await library.list());
  });
  ipcMain.handle('tandem:library.catalog', async (event, ...args) => {
    assertSender(event);
    z.tuple([]).parse(args);
    return readDiscovery(catalog);
  });
  ipcMain.handle('tandem:library.addFolder', async (event, ...args) => {
    assertSender(event);
    z.tuple([]).parse(args);
    const selected = await dialog.showOpenDialog(window, { title: 'Adicionar pasta de jogo', properties: ['openDirectory'] });
    const folder = selected.filePaths[0];
    if (selected.canceled || !folder) return null;
    return entryList.parse(await library.addFolder(folder));
  });
  ipcMain.handle('tandem:library.remove', async (event, ...args) => {
    assertSender(event);
    const [id] = z.tuple([LibraryIdSchema]).parse(args);
    return entryList.parse(await library.hide(id));
  });
  ipcMain.handle('tandem:library.art', (event, ...args) => {
    assertSender(event);
    return getArt(...artRequest.parse(args));
  });
  ipcMain.handle('tandem:library.chooseArt', async (event, ...args) => {
    assertSender(event);
    const [id, kind] = artRequest.parse(args);
    if (!library.getArtworkSource(id)) return null;
    const image = await dialog.showOpenDialog(window, {
      title: kind === 'cover' ? 'Escolher capa' : 'Escolher banner',
      properties: ['openFile'],
      filters: [{ name: 'Imagens PNG ou JPG', extensions: ['png', 'jpg', 'jpeg'] }],
    });
    if (!image.canceled && image.filePaths[0]) {
      await saveImage(artPath(id, kind), (await loadImage(image.filePaths[0])).toPNG());
    }
    return getArt(id, kind);
  });
  ipcMain.handle('tandem:library.resetArt', async (event, ...args) => {
    assertSender(event);
    const [id, kind] = artRequest.parse(args);
    if (!library.getArtworkSource(id)) return null;
    await rm(artPath(id, kind), { force: true });
    return getArt(id, kind);
  });
  return library;
}
