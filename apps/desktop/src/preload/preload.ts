import { contextBridge, ipcRenderer } from 'electron';
import { workflow } from './workflow.js';
import type { ArtKind, LibraryEntry } from '../shared/library.js';

export interface TandemInfo {
  version: string;
  platform: string;
}

contextBridge.exposeInMainWorld('tandem', {
  workflow,
  info: (): Promise<TandemInfo> => ipcRenderer.invoke('tandem:info'),
  library: {
    list: (): Promise<LibraryEntry[]> => ipcRenderer.invoke('tandem:library.list'),
    addFolder: (): Promise<LibraryEntry[] | null> => ipcRenderer.invoke('tandem:library.addFolder'),
    remove: (id: string): Promise<LibraryEntry[]> => ipcRenderer.invoke('tandem:library.remove', id),
    art: (id: string, kind: ArtKind): Promise<string | null> => ipcRenderer.invoke('tandem:library.art', id, kind),
    chooseArt: (id: string, kind: ArtKind): Promise<string | null> => ipcRenderer.invoke('tandem:library.chooseArt', id, kind),
    resetArt: (id: string, kind: ArtKind): Promise<string | null> => ipcRenderer.invoke('tandem:library.resetArt', id, kind),
  },
});
