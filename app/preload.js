'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('portal', {
  do: (name, arg) => ipcRenderer.invoke('do', name, arg),
  onState: (fn) => ipcRenderer.on('state', (e, state) => fn(state)),
});
