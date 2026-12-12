const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('museWin', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  pickFolder: () => ipcRenderer.invoke('settings:pick-folder'),
  permissions: () => ipcRenderer.invoke('permissions:status'),
  openMain: () => ipcRenderer.send('floating:open'),
  droppedFiles: (files) => ipcRenderer.send('floating:files', files),
  dictationDone: (text) => ipcRenderer.send('dictation:done', text),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  bridgeStatus: () => ipcRenderer.invoke('bridge:status'),
  bridgeRotate: () => ipcRenderer.send('bridge:rotate-token'),
  bridgeOpenLog: () => ipcRenderer.send('bridge:open-log'),
  bridgeCopySetup: () => ipcRenderer.send('bridge:copy-setup'),
  logOut: () => ipcRenderer.send('log-out'),
  winClose: () => ipcRenderer.send('win:close'),
  winMin: () => ipcRenderer.send('win:min'),
  winMax: () => ipcRenderer.send('win:max'),
  filePath: (file) => { try { return webUtils.getPathForFile(file); } catch { return file.path || file.name; } }
});
