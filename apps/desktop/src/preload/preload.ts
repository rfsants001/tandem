import { contextBridge, ipcRenderer } from 'electron';

export interface TandemInfo {
  version: string;
  platform: string;
}

// API mínima exposta ao renderer. Cada nova capacidade (biblioteca, instalar, LAN) entra aqui como um método tipado.
contextBridge.exposeInMainWorld('tandem', {
  info: (): Promise<TandemInfo> => ipcRenderer.invoke('tandem:info'),
});
