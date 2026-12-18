'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('posDesktop', Object.freeze({
  getAppInfo: () => ipcRenderer.invoke('pos:get-app-info'),
}));
