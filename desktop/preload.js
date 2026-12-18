'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('posDesktop', Object.freeze({
  getAppInfo: () => ipcRenderer.invoke('pos:get-app-info'),
  createBackup: (token) => ipcRenderer.invoke('pos:backup:create', token),
  chooseBackupDestination: (token) => ipcRenderer.invoke('pos:backup:choose-destination', token),
  getBackupPreferences: (token) => ipcRenderer.invoke('pos:backup:get-preferences', token),
  saveBackupPreferences: (token, preferences) => ipcRenderer.invoke('pos:backup:preferences', token, preferences),
  restoreBackup: (token) => ipcRenderer.invoke('pos:backup:restore', token),
  getPrinters: (token) => ipcRenderer.invoke('pos:printers:list', token),
  printCurrentPage: (token, options) => ipcRenderer.invoke('pos:print:current', token, options),
  reportPrintFailure: (token, message) => ipcRenderer.invoke('pos:print:failure', token, message),
  printInvoice: (token, saleId, paperWidth) => ipcRenderer.invoke('pos:print:invoice', token, saleId, paperWidth),
  printTestPage: (token, printerType) => ipcRenderer.invoke('pos:print:test', token, printerType),
}));
