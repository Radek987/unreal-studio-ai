import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('studioDesktop', {
  isElectron: true,
  getServerUrl: (): Promise<string> => ipcRenderer.invoke('studio:get-server-url'),
  pickFolder: (title?: string): Promise<string | null> => ipcRenderer.invoke('studio:pick-folder', title),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('studio:open-external', url),
});
