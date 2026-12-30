import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { startStudioServer, type StudioServerHandle } from '../server/index.js';

let mainWindow: BrowserWindow | null = null;
let studioServer: StudioServerHandle | null = null;

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);

async function createWindow() {
  studioServer = await startStudioServer();

  mainWindow = new BrowserWindow({
    width: 1460,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0c0f14',
    title: 'Unreal Studio — OpenCode Multi-Bot IDE',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    await mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('studio:get-server-url', () => studioServer?.url ?? 'http://127.0.0.1:43100');

ipcMain.handle('studio:pick-folder', async (_evt, title?: string) => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: title || 'Vyber složku UE 5.9 projektu',
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('studio:open-external', async (_evt, targetUrl: string) => {
  if (/^https?:\/\//i.test(targetUrl)) {
    await shell.openExternal(targetUrl);
  }
});

app.whenReady().then(() => {
  void createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (studioServer) {
    void studioServer.close();
    studioServer = null;
  }
});
