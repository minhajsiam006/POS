'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const jwt = require('jsonwebtoken');
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  safeStorage,
  screen,
  session,
} = require('electron');
const { startDesktopBackend } = require('./backend');
const { createPrintOptions, getWindowsPrinters } = require('./print-service');
const {
  createBackup,
  installBackupRestore,
  prepareBackupRestore,
  pruneBackups,
  verifyBackup,
} = require('./backup-service');

function loadStoredJwtSecret(userDataPath) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows secure credential storage is unavailable');
  }
  const secretPath = path.join(userDataPath, 'jwt-secret.bin');
  if (!fs.existsSync(secretPath)) return null;
  let secret;
  try {
    secret = safeStorage.decryptString(fs.readFileSync(secretPath));
  } catch (error) {
    throw new Error(`Could not decrypt the local application secret: ${error.message}`);
  }
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('The local application secret is invalid');
  }
  return secret;
}

function loadOrCreateJwtSecret(userDataPath) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows secure credential storage is unavailable');
  }
  fs.mkdirSync(userDataPath, { recursive: true });
  const secretPath = path.join(userDataPath, 'jwt-secret.bin');
  const settingsPath = path.join(userDataPath, 'settings.json');
  let settings = {};
  if (fs.existsSync(settingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch (error) {
      throw new Error(`Could not read application settings: ${error.message}`);
    }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('Application settings must contain a JSON object');
    }
  }

  let secret = loadStoredJwtSecret(userDataPath);
  if (!secret) {
    secret = settings.jwtSecret;
    if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) {
      secret = crypto.randomBytes(48).toString('hex');
    }
    const temporaryPath = `${secretPath}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryPath, safeStorage.encryptString(secret), { mode: 0o600 });
    fs.renameSync(temporaryPath, secretPath);
  }
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('The local application secret is invalid');
  }
  if (Object.prototype.hasOwnProperty.call(settings, 'jwtSecret')) {
    delete settings.jwtSecret;
    const temporaryPath = `${settingsPath}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporaryPath, settingsPath);
  }
  return secret;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName('POS');
  const smokeMode = process.argv.includes('--smoke-test');
  const smokeUserDataPath = smokeMode
    ? process.env.POS_ELECTRON_SMOKE_USER_DATA
    : null;
  if (smokeMode && (!smokeUserDataPath || !path.isAbsolute(smokeUserDataPath))) {
    console.error('POS_ELECTRON_SMOKE_USER_DATA must be an absolute path for smoke tests.');
    app.quit();
  }
  app.setPath('userData', smokeUserDataPath || path.join(app.getPath('appData'), 'POS'));

  let backend = null;
  let window = null;
  let jwtSecret = null;
  let shutdownStarted = false;
  let shutdownComplete = false;
  let boundsTimer = null;
  let smokeTimer = null;
  let automaticBackupTimer = null;
  let backupPromise = null;
  let restoreInProgress = false;
  const printWindows = new Set();
  const pendingPrintJobs = new Map();
  const smokeExternalRequests = new Set();

  function writeLog(message, error) {
    try {
      const logDirectory = path.join(app.getPath('userData'), 'logs');
      fs.mkdirSync(logDirectory, { recursive: true });
      const detail = error && error.stack ? `\n${error.stack}` : '';
      fs.appendFileSync(
        path.join(logDirectory, 'application.log'),
        `[${new Date().toISOString()}] ${message}${detail}\n`
      );
    } catch (logError) {
      console.error('Could not write POS application log:', logError);
    }
  }

  function smokeProgress(message) {
    if (!smokeMode) return;
    writeLog(`Electron smoke test: ${message}`);
    console.log(`Electron smoke test: ${message}`);
  }

  function smokeRequest(requestPath, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const headers = {
        Host: `127.0.0.1:${backend.port}`,
        Origin: backend.baseUrl,
      };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = payload.length;
      }
      const request = http.request({
        host: '127.0.0.1',
        port: backend.port,
        path: requestPath,
        method: payload ? 'POST' : 'GET',
        headers,
        timeout: 5000,
      }, (response) => {
        let responseBody = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { responseBody += chunk; });
        response.on('end', () => {
          try {
            const result = JSON.parse(responseBody);
            if (response.statusCode < 200 || response.statusCode >= 300) {
              reject(new Error(result.error && result.error.message
                ? result.error.message
                : `Smoke API request failed (${response.statusCode})`));
            } else {
              resolve(result);
            }
          } catch (error) {
            reject(error);
          }
        });
      });
      request.on('timeout', () => request.destroy(new Error(`Smoke API request timed out: ${requestPath}`)));
      request.on('error', reject);
      if (payload) request.write(payload);
      request.end();
    });
  }

  function installMenu() {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'File', submenu: [{ role: 'quit' }] },
      { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }] },
    ]));
  }

  function visibleBounds(bounds) {
    if (!bounds || !Number.isInteger(bounds.width) || !Number.isInteger(bounds.height)) return null;
    const displays = screen.getAllDisplays();
    const visible = displays.some((display) => {
      const area = display.workArea;
      return bounds.x < area.x + area.width
        && bounds.x + bounds.width > area.x
        && bounds.y < area.y + area.height
        && bounds.y + bounds.height > area.y;
    });
    if (!visible) return { width: 1440, height: 900 };
    return {
      x: bounds.x,
      y: bounds.y,
      width: Math.max(900, bounds.width),
      height: Math.max(650, bounds.height),
    };
  }

  function persistWindowState() {
    if (!backend || !window || window.isDestroyed()) return;
    const state = window.isMaximized() ? window.getNormalBounds() : window.getBounds();
    backend.saveWindowBounds(state, window.isMaximized());
  }

  function createWindow() {
    const stored = backend.settings.windowBounds || { width: 1440, height: 900 };
    const bounds = visibleBounds(stored) || { width: 1440, height: 900 };
    window = new BrowserWindow({
      ...bounds,
      minWidth: 900,
      minHeight: 650,
      show: false,
      title: 'POS',
      icon: app.isPackaged
        ? path.join(process.resourcesPath, 'pos.ico')
        : path.join(__dirname, 'resources', 'pos.ico'),
      backgroundColor: '#f1f5f9',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });

    const trustedOrigin = new URL(backend.baseUrl).origin;
    if (smokeMode) {
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
        (details, callback) => {
          let origin;
          try {
            origin = new URL(details.url).origin;
          } catch {
            origin = 'invalid URL';
          }
          if (origin !== trustedOrigin) {
            smokeExternalRequests.add(origin);
            callback({ cancel: true });
            return;
          }
          callback({});
        }
      );
    }
    const allowNavigation = (event, target) => {
      let targetOrigin;
      try {
        targetOrigin = new URL(target).origin;
      } catch {
        event.preventDefault();
        return;
      }
      if (targetOrigin !== trustedOrigin) event.preventDefault();
    };
    window.webContents.on('will-navigate', allowNavigation);
    window.webContents.on('will-redirect', allowNavigation);
    window.webContents.setWindowOpenHandler((details) => {
      try {
        const target = new URL(details.url);
        if (target.origin !== trustedOrigin || target.pathname !== '/invoice') {
          return { action: 'deny' };
        }
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 900,
            height: 900,
            webPreferences: {
              preload: path.join(__dirname, 'preload.js'),
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              webSecurity: true,
              allowRunningInsecureContent: false,
            },
          },
        };
      } catch {
        return { action: 'deny' };
      }
    });
    window.webContents.on('did-create-window', (child) => {
      printWindows.add(child.webContents);
      child.webContents.on('will-navigate', allowNavigation);
      child.webContents.on('will-redirect', allowNavigation);
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      child.once('closed', () => printWindows.delete(child.webContents));
    });
    window.webContents.on('will-attach-webview', (event) => event.preventDefault());
    window.webContents.on('did-fail-load', (_event, code, description, validatedURL, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        writeLog(`Renderer failed to load ${validatedURL}: ${description} (${code})`);
        if (smokeMode) {
          process.exitCode = 1;
          app.quit();
        }
      }
    });
    window.once('ready-to-show', () => window.show());
    if (smokeMode) {
      smokeTimer = setTimeout(() => {
        process.exitCode = 1;
        writeLog('Electron window smoke test timed out');
        console.error('Electron window smoke test timed out.');
        app.exit(1);
      }, 20000);
      window.webContents.once('did-finish-load', async () => {
        try {
          smokeProgress('renderer loaded');
          const hasBridge = await window.webContents.executeJavaScript(
            'typeof window.posDesktop.getAppInfo === "function"'
              + ' && typeof window.posDesktop.createBackup === "function"'
              + ' && typeof window.posDesktop.restoreBackup === "function"'
              + ' && typeof window.posDesktop.getPrinters === "function"'
              + ' && typeof window.posDesktop.printCurrentPage === "function"'
              + ' && typeof window.posDesktop.printInvoice === "function"'
              + ' && typeof window.posDesktop.printTestPage === "function"'
          );
          if (!hasBridge) {
            throw new Error('Secure preload API is unavailable in the renderer');
          }
          smokeProgress('preload bridge passed');
          smokeProgress('checking first-run status');
          const firstRun = await smokeRequest('/api/setup/status');
          smokeProgress(`first-run status received (initialized=${firstRun.initialized})`);
          if (!firstRun.initialized) {
            await smokeRequest('/api/setup/initialize', {
              shopName: 'Smoke Test Shop',
              adminName: 'Smoke Test',
              adminUsername: 'smoke-admin',
              adminPassword: 'smoke-test-password-1',
            });
            smokeProgress('first-run setup completed');
          }
          const login = await smokeRequest('/api/auth/login', {
            username: 'smoke-admin',
            password: 'smoke-test-password-1',
          });
          smokeProgress('offline authentication passed');
          const serializedInfo = await window.webContents.executeJavaScript(
            'window.posDesktop.getAppInfo().then((info) => JSON.stringify(info))'
          );
          const info = JSON.parse(serializedInfo);
          smokeProgress('application info IPC passed');
          const serializedPreferences = await window.webContents.executeJavaScript(
            `window.posDesktop.getBackupPreferences(${JSON.stringify(login.token)}).then((value) => JSON.stringify(value))`
          );
          const preferences = JSON.parse(serializedPreferences);
          smokeProgress('backup preferences IPC passed');
          let printers = [];
          await window.webContents.executeJavaScript(
            `(() => {
              window.__posSmokePrinterResult = null;
              window.posDesktop.getPrinters(${JSON.stringify(login.token)}).then(
                (value) => { window.__posSmokePrinterResult = { printers: value }; },
                (error) => { window.__posSmokePrinterResult = { error: error.message }; }
              );
              return true;
            })()`
          );
          const printerDeadline = Date.now() + 14000;
          let printerResult = null;
          while (Date.now() < printerDeadline && !printerResult) {
            const result = await window.webContents.executeJavaScript(
              'window.__posSmokePrinterResult'
                + ' ? JSON.stringify(window.__posSmokePrinterResult) : null'
            );
            if (result !== null) printerResult = JSON.parse(result);
            else await new Promise((resolve) => setTimeout(resolve, 250));
          }
          if (!printerResult) {
            smokeProgress('printer IPC response timed out; physical printer availability is unverified');
          } else if (printerResult.error) {
            if (!printerResult.error.includes('Printer enumeration timed out')) {
              throw new Error(printerResult.error);
            }
            smokeProgress('printer enumeration timed out; physical printer availability is unverified');
          } else {
            printers = printerResult.printers;
            smokeProgress('printer enumeration IPC passed');
          }
          const serializedBackup = await window.webContents.executeJavaScript(
            `window.posDesktop.createBackup(${JSON.stringify(login.token)}).then((value) => JSON.stringify(value))`
          );
          const backup = JSON.parse(serializedBackup);
          smokeProgress('manual backup IPC passed');
          if (info.name !== 'POS' || !info.version) {
            throw new Error('Secure preload API returned invalid application information');
          }
          if (!preferences.automaticBackupEnabled
            || !Array.isArray(printers)
            || !backup.path
            || !fs.existsSync(path.join(backup.path, 'manifest.json'))) {
            throw new Error('Admin-gated backup IPC smoke test failed');
          }
          const settings = JSON.parse(fs.readFileSync(
            path.join(app.getPath('userData'), 'settings.json'),
            'utf8'
          ));
          if (Object.prototype.hasOwnProperty.call(settings, 'jwtSecret')
            || !fs.existsSync(path.join(app.getPath('userData'), 'jwt-secret.bin'))) {
            throw new Error('Application secret was not persisted using Windows secure storage');
          }
          if (smokeExternalRequests.size > 0) {
            throw new Error(
              `Offline smoke test attempted external requests: ${[...smokeExternalRequests].join(', ')}`
            );
          }
          smokeProgress('no external network requests observed');
          console.log(`Electron window/preload/backup smoke test passed (${info.name} ${info.version})`);
        } catch (error) {
          process.exitCode = 1;
          writeLog('Electron window/preload smoke test failed', error);
          console.error('Electron window/preload smoke test failed:', error);
        } finally {
          clearTimeout(smokeTimer);
          app.quit();
        }
      });
    }
    window.on('resize', () => {
      clearTimeout(boundsTimer);
      boundsTimer = setTimeout(persistWindowState, 300);
    });
    window.on('move', () => {
      clearTimeout(boundsTimer);
      boundsTimer = setTimeout(persistWindowState, 300);
    });
    window.on('close', persistWindowState);
    window.on('closed', () => { window = null; });

    const expectedUrl = backend.baseUrl;
    window.loadURL(expectedUrl).catch((error) => {
      writeLog('Could not load local POS interface', error);
      if (smokeMode) process.exitCode = 1;
      else dialog.showErrorBox('POS could not start', 'The local application interface could not be loaded. Restart POS or contact support.');
      app.quit();
    });
    if (backend.settings.windowBounds && backend.settings.windowBounds.maximized) window.maximize();
  }

  function registerIpc() {
    function validateSender(event, allowPrintWindow = false) {
      let senderOrigin = null;
      try {
        senderOrigin = new URL(event.senderFrame.url).origin;
      } catch {
        senderOrigin = null;
      }
      const isMainWindow = window && event.sender === window.webContents;
      const isPrintWindow = allowPrintWindow && printWindows.has(event.sender);
      if ((!isMainWindow && !isPrintWindow)
        || event.senderFrame !== event.sender.mainFrame
        || senderOrigin !== new URL(backend.baseUrl).origin) {
        throw new Error('Unauthorized desktop request');
      }
    }

    function requireUser(event, token, allowPrintWindow = false) {
      validateSender(event, allowPrintWindow);
      if (typeof token !== 'string' || token.length > 4096) {
        throw new Error('An authenticated session is required');
      }
      let payload;
      try {
        payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
      } catch {
        throw new Error('The session is invalid or expired');
      }
      const user = backend.db.prepare(
        'SELECT role, is_active, token_version FROM users WHERE id = ?'
      ).get(payload.sub);
      if (!user || !user.is_active || user.token_version !== payload.tv) {
        throw new Error('The session is no longer valid');
      }
      return user;
    }

    function requireAdmin(event, token) {
      const user = requireUser(event, token);
      if (user.role !== 'admin') {
        throw new Error('Administrator access is required');
      }
      return user;
    }

    function finishPrintJob(contents, error, result) {
      const job = pendingPrintJobs.get(contents);
      if (!job) return;
      pendingPrintJobs.delete(contents);
      printWindows.delete(contents);
      clearTimeout(job.timeout);
      const printWindow = BrowserWindow.fromWebContents(contents);
      if (printWindow && !printWindow.isDestroyed()) printWindow.destroy();
      if (error) job.reject(error);
      else job.resolve(result);
    }

    function openPrintWindow(url, timeoutMessage) {
      const printWindow = new BrowserWindow({
        show: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          allowRunningInsecureContent: false,
        },
      });
      const contents = printWindow.webContents;
      printWindows.add(contents);
      let resolveJob;
      let rejectJob;
      const completion = new Promise((resolve, reject) => {
        resolveJob = resolve;
        rejectJob = reject;
      });
      completion.catch(() => {});
      const timeout = setTimeout(() => {
        finishPrintJob(contents, new Error(timeoutMessage));
      }, 60000);
      pendingPrintJobs.set(contents, { resolve: resolveJob, reject: rejectJob, timeout });
      const trustedOrigin = new URL(backend.baseUrl).origin;
      contents.on('will-navigate', (navigationEvent, target) => {
        try {
          if (new URL(target).origin !== trustedOrigin) navigationEvent.preventDefault();
        } catch {
          navigationEvent.preventDefault();
        }
      });
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      printWindow.once('closed', () => {
        finishPrintJob(contents, new Error('Print window closed before printing'));
      });
      printWindow.loadURL(url).catch((error) => finishPrintJob(contents, error));
      return completion;
    }

    async function printCurrentPage(event, token, printOptions = {}) {
      const user = requireUser(event, token, true);
      const currentUrl = event.senderFrame.url;
      const current = new URL(currentUrl);
      const printers = await getWindowsPrinters();
      const row = backend.db.prepare('SELECT value FROM app_settings WHERE key = ?').get('shop');
      const settings = row ? JSON.parse(row.value) : {};
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new Error('Saved shop printer settings are invalid');
      }
      const options = createPrintOptions({
        pathname: current.pathname,
        role: user.role,
        settings,
        printOptions,
        printers,
      });
      try {
        const result = await new Promise((resolve, reject) => {
          event.sender.print(options, (success, failureReason) => {
            if (!success) {
              reject(new Error(failureReason || 'The printer could not complete the job'));
              return;
            }
            resolve({ success: true });
          });
        });
        if (pendingPrintJobs.has(event.sender)) finishPrintJob(event.sender, null, result);
        return result;
      } catch (error) {
        if (pendingPrintJobs.has(event.sender)) finishPrintJob(event.sender, error);
        throw error;
      }
    }

    ipcMain.handle('pos:get-app-info', (event) => {
      validateSender(event);
      return { name: app.getName(), version: app.getVersion() };
    });
    ipcMain.handle('pos:backup:create', async (event, token) => {
      requireAdmin(event, token);
      if (restoreInProgress) throw new Error('A restore is already in progress');
      if (backupPromise) await backupPromise;
      backupPromise = createBackup({
        db: backend.db,
        userDataPath: app.getPath('userData'),
        destinationParent: backend.settings.backupDestination,
        appVersion: app.getVersion(),
      });
      try {
        const result = await backupPromise;
        try {
          pruneBackups({
            destinationParent: backend.settings.backupDestination,
            retentionDays: backend.settings.backupRetentionDays,
          });
        } catch (error) {
          writeLog('Backup retention cleanup failed', error);
        }
        return { path: result.path, createdAt: result.manifest.createdAt };
      } finally {
        backupPromise = null;
      }
    });
    ipcMain.handle('pos:backup:get-preferences', (event, token) => {
      requireAdmin(event, token);
      return {
        automaticBackupEnabled: backend.settings.automaticBackupEnabled,
        backupRetentionDays: backend.settings.backupRetentionDays,
        backupDestination: backend.settings.backupDestination,
      };
    });
    ipcMain.handle('pos:backup:choose-destination', async (event, token) => {
      requireAdmin(event, token);
      const result = await dialog.showOpenDialog(window, {
        title: 'Choose a backup folder',
        defaultPath: backend.settings.backupDestination,
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) return { canceled: true };
      backend.updateRuntimeSettings({ backupDestination: path.resolve(result.filePaths[0]) });
      return { canceled: false, path: backend.settings.backupDestination };
    });
    ipcMain.handle('pos:backup:preferences', (event, token, preferences) => {
      requireAdmin(event, token);
      if (!preferences || typeof preferences.automaticBackupEnabled !== 'boolean'
        || !Number.isInteger(preferences.backupRetentionDays)
        || preferences.backupRetentionDays < 1 || preferences.backupRetentionDays > 3650) {
        throw new Error('Backup preferences are invalid');
      }
      backend.updateRuntimeSettings({
        automaticBackupEnabled: preferences.automaticBackupEnabled,
        backupRetentionDays: preferences.backupRetentionDays,
      });
      return {
        automaticBackupEnabled: backend.settings.automaticBackupEnabled,
        backupRetentionDays: backend.settings.backupRetentionDays,
        backupDestination: backend.settings.backupDestination,
      };
    });
    ipcMain.handle('pos:backup:restore', async (event, token) => {
      requireAdmin(event, token);
      if (restoreInProgress) throw new Error('A restore is already in progress');
      if (backupPromise) await backupPromise;
      const selection = await dialog.showOpenDialog(window, {
        title: 'Select a POS backup folder',
        properties: ['openDirectory'],
      });
      if (selection.canceled || !selection.filePaths[0]) return { canceled: true };
      const selectedPath = path.resolve(selection.filePaths[0]);
      const verified = verifyBackup(selectedPath);
      const confirmation = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'Restore POS backup?',
        message: 'Restoring replaces current products, sales, settings, and uploaded files.',
        detail: `Backup created: ${verified.manifest.createdAt}\nA safety backup will be created before replacement.`,
        buttons: ['Restore backup', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (confirmation.response !== 0) return { canceled: true };

      const userDataPath = app.getPath('userData');
      const safetyBackup = await createBackup({
        db: backend.db,
        userDataPath,
        destinationParent: path.join(userDataPath, 'backups'),
        appVersion: app.getVersion(),
      });
      const restore = prepareBackupRestore({ backupPath: selectedPath, userDataPath });
      writeRestoreMarker(userDataPath, safetyBackup.path, restore.staging);
      restoreInProgress = true;
      for (const contents of [...printWindows]) {
        const printWindow = BrowserWindow.fromWebContents(contents);
        if (printWindow && !printWindow.isDestroyed()) printWindow.destroy();
        else printWindows.delete(contents);
      }
      clearTimeout(boundsTimer);
      persistWindowState();
      window.destroy();
      window = null;
      await stopBackend();

      try {
        installBackupRestore({ staging: restore.staging, userDataPath });
        backend = await startDesktopBackend(userDataPath, { jwtSecret });
        shutdownComplete = false;
        fs.rmSync(path.join(userDataPath, 'restore-recovery.json'));
        createWindow();
        return { canceled: false, safetyBackupPath: safetyBackup.path };
      } catch (restoreError) {
        writeLog('Backup restore failed; attempting to recover the pre-restore safety backup', restoreError);
        if (backend) await stopBackend();
        try {
          const recovery = prepareBackupRestore({ backupPath: safetyBackup.path, userDataPath });
          installBackupRestore({ staging: recovery.staging, userDataPath });
          backend = await startDesktopBackend(userDataPath, { jwtSecret });
          shutdownComplete = false;
          fs.rmSync(path.join(userDataPath, 'restore-recovery.json'));
          createWindow();
        } catch (recoveryError) {
          writeLog('Pre-restore safety recovery failed', recoveryError);
          dialog.showErrorBox(
            'Restore recovery failed',
            `POS could not restart after restore. The safety backup is at:\n${safetyBackup.path}\n\n${recoveryError.message}`
          );
          app.quit();
        }
        throw new Error(`Restore failed. The pre-restore safety backup was used for recovery: ${restoreError.message}`);
      } finally {
        restoreInProgress = false;
      }
    });
    ipcMain.on('pos:printers:list:request', (event, request) => {
      if (!request || typeof request !== 'object' || Array.isArray(request)
        || typeof request.requestId !== 'string'
        || request.requestId.length > 80
        || !/^\d+-\d+$/.test(request.requestId)) {
        writeLog('Rejected a printer enumeration request with an invalid request ID');
        return;
      }
      const requestId = request.requestId;
      const reply = event.reply.bind(event);
      const respond = (response) => {
        if (!event.sender.isDestroyed()) {
          reply('pos:printers:list:result', { requestId, ...response });
          writeLog('Sent the Windows printer enumeration response');
        } else {
          writeLog('Skipped the printer enumeration response because the window was closed');
        }
      };
      (async () => {
        try {
          requireAdmin(event, request.token);
          writeLog('Enumerating installed Windows printers');
          const printers = await getWindowsPrinters();
          writeLog(`Windows printer enumeration returned ${printers.length} printer(s)`);
          const printerList = printers.map((printer) => ({
            name: printer.name,
            displayName: printer.displayName,
            isDefault: Boolean(printer.isDefault),
          }));
          respond({ printersJson: JSON.stringify(printerList) });
        } catch (error) {
          writeLog('Windows printer enumeration failed', error);
          respond({ error: error.message });
        }
      })().catch((error) => writeLog('Could not send the printer enumeration response', error));
    });
    ipcMain.handle('pos:print:current', async (event, token, printOptions) => {
      try {
        return await printCurrentPage(event, token, printOptions);
      } catch (error) {
        if (pendingPrintJobs.has(event.sender)) finishPrintJob(event.sender, error);
        throw error;
      }
    });
    ipcMain.handle('pos:print:failure', (event, token, message) => {
      requireUser(event, token, true);
      if (!pendingPrintJobs.has(event.sender)) return { reported: false };
      if (typeof message !== 'string' || !message.trim() || message.length > 1000) {
        throw new Error('Print failure details are invalid');
      }
      finishPrintJob(event.sender, new Error(message.trim()));
      return { reported: true };
    });
    ipcMain.handle('pos:print:invoice', async (event, token, saleId, paperWidth) => {
      const user = requireUser(event, token);
      const current = new URL(event.senderFrame.url);
      if (!['/sales', '/pos'].includes(current.pathname)
        || !['admin', 'cashier'].includes(user.role)) {
        throw new Error('You are not allowed to print an invoice');
      }
      if (!Number.isSafeInteger(Number(saleId)) || Number(saleId) < 1
        || ![58, 80].includes(Number(paperWidth))) {
        throw new Error('Invoice print request is invalid');
      }
      return openPrintWindow(
        `${backend.baseUrl}/invoice?id=${encodeURIComponent(Number(saleId))}`
          + `&w=${Number(paperWidth)}&autoprint=1&embed=1&nativePrint=1`,
        'Invoice printing timed out'
      );
    });
    ipcMain.handle('pos:print:test', (event, token, printerType) => {
      requireAdmin(event, token);
      const current = new URL(event.senderFrame.url);
      if (current.pathname !== '/settings') {
        throw new Error('Test printing is only available from Settings');
      }
      if (!['invoice', 'barcode'].includes(printerType)) {
        throw new Error('Printer type is invalid');
      }
      return openPrintWindow(
        `${backend.baseUrl}/printer-test?type=${printerType}`,
        `${printerType === 'invoice' ? 'Invoice' : 'Barcode'} printer test timed out`
      );
    });
  }

  function localDayKey(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function writeRestoreMarker(userDataPath, backupPath, restoreStagingPath) {
    const markerPath = path.join(userDataPath, 'restore-recovery.json');
    const temporaryPath = `${markerPath}.${process.pid}.tmp`;
    const marker = {
      formatVersion: 1,
      safetyBackupName: path.basename(backupPath),
      restoreStagingName: path.basename(restoreStagingPath),
    };
    fs.writeFileSync(temporaryPath, `${JSON.stringify(marker)}\n`, { mode: 0o600 });
    fs.renameSync(temporaryPath, markerPath);
  }

  function readRestoreMarker(userDataPath) {
    const markerPath = path.join(userDataPath, 'restore-recovery.json');
    let marker;
    try {
      marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    } catch (error) {
      throw new Error(`Could not read the interrupted-restore recovery marker: ${error.message}`);
    }
    if (!marker || marker.formatVersion !== 1
      || typeof marker.safetyBackupName !== 'string'
      || !/^POS-Backup-[A-Za-z0-9T._-]+$/.test(marker.safetyBackupName)
      || typeof marker.restoreStagingName !== 'string'
      || !/^\.pos-restore-[A-Za-z0-9-]+$/.test(marker.restoreStagingName)) {
      throw new Error('The interrupted-restore recovery marker is invalid');
    }
    return marker;
  }

  async function recoverInterruptedRestore(userDataPath, startupError) {
    const marker = readRestoreMarker(userDataPath);
    const markerPath = path.join(userDataPath, 'restore-recovery.json');
    const safetyBackupPath = path.join(userDataPath, 'backups', marker.safetyBackupName);
    const interruptedStagingPath = path.join(userDataPath, marker.restoreStagingName);
    try {
      const recovery = prepareBackupRestore({ backupPath: safetyBackupPath, userDataPath });
      installBackupRestore({ staging: recovery.staging, userDataPath });
      if (fs.existsSync(interruptedStagingPath)) {
        fs.rmSync(interruptedStagingPath, { recursive: true, force: true });
      }
      backend = await startDesktopBackend(userDataPath, { jwtSecret });
      fs.rmSync(markerPath);
      writeLog('Recovered the pre-restore safety backup after an interrupted restore', startupError);
    } catch (error) {
      throw new Error(
        `POS could not recover the pre-restore safety backup. Original startup error: ${startupError.message}. Recovery error: ${error.message}`
      );
    }
  }

  async function runAutomaticBackup() {
    if (!backend || restoreInProgress || backupPromise
      || !backend.settings.automaticBackupEnabled
      || backend.settings.lastAutomaticBackupDay === localDayKey()
      || !backend.db.prepare('SELECT 1 FROM users LIMIT 1').get()) return;
    backupPromise = createBackup({
      db: backend.db,
      userDataPath: app.getPath('userData'),
      destinationParent: backend.settings.backupDestination,
      appVersion: app.getVersion(),
    });
    try {
      await backupPromise;
      backend.updateRuntimeSettings({ lastAutomaticBackupDay: localDayKey() });
      writeLog('Automatic daily backup completed');
      try {
        pruneBackups({
          destinationParent: backend.settings.backupDestination,
          retentionDays: backend.settings.backupRetentionDays,
        });
      } catch (error) {
        writeLog('Automatic backup retention cleanup failed', error);
      }
    } catch (error) {
      writeLog('Automatic daily backup failed', error);
    } finally {
      backupPromise = null;
    }
  }

  function startBackupScheduler() {
    clearInterval(automaticBackupTimer);
    automaticBackupTimer = setInterval(runAutomaticBackup, 60 * 1000);
    setTimeout(runAutomaticBackup, 30000);
  }

  async function start() {
    try {
      const userDataPath = app.getPath('userData');
      const restoreMarkerPath = path.join(userDataPath, 'restore-recovery.json');
      const restoreRecoveryPending = fs.existsSync(restoreMarkerPath);
      jwtSecret = restoreRecoveryPending
        ? loadStoredJwtSecret(userDataPath)
        : null;
      if (!jwtSecret) jwtSecret = loadOrCreateJwtSecret(userDataPath);
      const restoreMarker = restoreRecoveryPending ? readRestoreMarker(userDataPath) : null;
      let recoveredInterruptedRestore = false;
      if (restoreMarker) {
        if (fs.existsSync(path.join(userDataPath, restoreMarker.restoreStagingName))) {
          await recoverInterruptedRestore(userDataPath, new Error('A restore was interrupted while replacing application data'));
          recoveredInterruptedRestore = true;
        }
      }
      if (!recoveredInterruptedRestore) {
        try {
          backend = await startDesktopBackend(userDataPath, { jwtSecret });
        } catch (startupError) {
          if (!fs.existsSync(restoreMarkerPath)) throw startupError;
          writeLog('Startup failed with a pending restore recovery marker', startupError);
          await recoverInterruptedRestore(userDataPath, startupError);
        }
      }
      if (restoreRecoveryPending && fs.existsSync(restoreMarkerPath)) {
        fs.rmSync(restoreMarkerPath);
        writeLog('Completed startup after an interrupted restore');
      }
      installMenu();
      registerIpc();
      createWindow();
      startBackupScheduler();
    } catch (error) {
      writeLog('Desktop startup failed', error);
      if (smokeMode) process.exitCode = 1;
      else {
        dialog.showErrorBox(
          'POS could not start',
          `The local database or application server could not be started.\n\n${error.message}`
        );
      }
      await stopBackend();
      app.quit();
    }
  }

  async function stopBackend() {
    if (!backend || shutdownComplete) {
      shutdownComplete = true;
      return;
    }
    try {
      await backend.shutdown();
    } catch (error) {
      writeLog('Desktop backend shutdown failed', error);
    } finally {
      backend = null;
      shutdownComplete = true;
    }
  }

  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  app.on('before-quit', (event) => {
    if (shutdownComplete) return;
    event.preventDefault();
    if (shutdownStarted) return;
    shutdownStarted = true;
    clearTimeout(boundsTimer);
    clearTimeout(smokeTimer);
    clearInterval(automaticBackupTimer);
    persistWindowState();
    stopBackend().finally(() => app.quit());
  });

  app.on('window-all-closed', () => {
    if (!restoreInProgress && process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (backend && !window) createWindow();
  });
  process.on('uncaughtException', (error) => {
    writeLog('Uncaught desktop process exception', error);
    dialog.showErrorBox('POS encountered an error', 'The application encountered an unexpected error and will close. Your saved data is preserved.');
    app.quit();
  });
  process.on('unhandledRejection', (error) => {
    writeLog('Unhandled desktop process rejection', error);
  });
  app.whenReady().then(start);
}
