// Runs in the isolated preload world, written as an Electron preload: require('electron') gives
// it contextBridge (expose a safe surface to the page) and ipcRenderer (call ipcMain handlers).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  ping: (message) => ipcRenderer.invoke('ping', message),
});
