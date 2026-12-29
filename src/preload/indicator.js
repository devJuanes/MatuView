'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('indicator', {
  onState: (callback) => {
    ipcRenderer.on('indicator:state', (_event, state) => callback(state));
    ipcRenderer.send('indicator:action', 'ready');
  },
  action: (name) => {
    if (['end', 'revoke', 'show'].includes(name)) ipcRenderer.send('indicator:action', name);
  },
});
