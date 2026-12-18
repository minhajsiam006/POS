'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let nextPrinterRequestId = 0;

function getPrinters(token) {
  const requestId = `${Date.now()}-${++nextPrinterRequestId}`;
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      ipcRenderer.removeListener('pos:printers:list:result', onResult);
    };
    const onResult = (_event, response) => {
      if (!response || response.requestId !== requestId) return;
      cleanup();
      if (typeof response.error === 'string' && response.error) {
        reject(new Error(response.error));
        return;
      }
      try {
        if (typeof response.printersJson !== 'string') {
          throw new Error('Windows printer enumeration returned invalid data');
        }
        const printers = JSON.parse(response.printersJson);
        if (!Array.isArray(printers)) {
          throw new Error('Windows printer enumeration returned invalid data');
        }
        resolve(printers);
      } catch (error) {
        reject(error);
      }
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(
        'Printer enumeration timed out while waiting for the local printer service.'
      ));
    }, 12000);
    try {
      ipcRenderer.on('pos:printers:list:result', onResult);
      ipcRenderer.send('pos:printers:list:request', { requestId, token });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

contextBridge.exposeInMainWorld('posDesktop', Object.freeze({
  getAppInfo: () => ipcRenderer.invoke('pos:get-app-info'),
  createBackup: (token) => ipcRenderer.invoke('pos:backup:create', token),
  chooseBackupDestination: (token) => ipcRenderer.invoke('pos:backup:choose-destination', token),
  getBackupPreferences: (token) => ipcRenderer.invoke('pos:backup:get-preferences', token),
  saveBackupPreferences: (token, preferences) => ipcRenderer.invoke('pos:backup:preferences', token, preferences),
  restoreBackup: (token) => ipcRenderer.invoke('pos:backup:restore', token),
  getPrinters,
  printCurrentPage: (token, options) => ipcRenderer.invoke('pos:print:current', token, options),
  reportPrintFailure: (token, message) => ipcRenderer.invoke('pos:print:failure', token, message),
  printInvoice: (token, saleId, paperWidth) => ipcRenderer.invoke('pos:print:invoice', token, saleId, paperWidth),
  printTestPage: (token, printerType) => ipcRenderer.invoke('pos:print:test', token, printerType),
}));
