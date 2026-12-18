'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  safeStorage,
  screen,
} = require('electron');
const { startDesktopBackend } = require('./backend');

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

  let secret;
  if (fs.existsSync(secretPath)) {
    try {
      secret = safeStorage.decryptString(fs.readFileSync(secretPath));
    } catch (error) {
      throw new Error(`Could not decrypt the local application secret: ${error.message}`);
    }
  } else {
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
  let shutdownStarted = false;
  let shutdownComplete = false;
  let boundsTimer = null;
  let smokeTimer = null;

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
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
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
        console.error('Electron window smoke test timed out.');
        app.quit();
      }, 20000);
      window.webContents.once('did-finish-load', async () => {
        try {
          const hasBridge = await window.webContents.executeJavaScript(
            'typeof window.posDesktop.getAppInfo === "function"'
          );
          if (!hasBridge) {
            throw new Error('Secure preload API is unavailable in the renderer');
          }
          const serialized = await window.webContents.executeJavaScript(
            'window.posDesktop.getAppInfo().then((info) => JSON.stringify(info))'
          );
          const info = JSON.parse(serialized);
          if (info.name !== 'POS' || !info.version) {
            throw new Error('Secure preload API returned invalid application information');
          }
          const settings = JSON.parse(fs.readFileSync(
            path.join(app.getPath('userData'), 'settings.json'),
            'utf8'
          ));
          if (Object.prototype.hasOwnProperty.call(settings, 'jwtSecret')
            || !fs.existsSync(path.join(app.getPath('userData'), 'jwt-secret.bin'))) {
            throw new Error('Application secret was not persisted using Windows secure storage');
          }
          console.log(`Electron window/preload smoke test passed (${info.name} ${info.version})`);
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
    ipcMain.handle('pos:get-app-info', (event) => {
      let senderOrigin = null;
      try {
        senderOrigin = new URL(event.senderFrame.url).origin;
      } catch {
        senderOrigin = null;
      }
      if (!window || event.sender !== window.webContents || senderOrigin !== new URL(backend.baseUrl).origin) {
        throw new Error('Unauthorized application information request');
      }
      return { name: app.getName(), version: app.getVersion() };
    });
  }

  async function start() {
    try {
      const userDataPath = app.getPath('userData');
      const jwtSecret = loadOrCreateJwtSecret(userDataPath);
      backend = await startDesktopBackend(userDataPath, { jwtSecret });
      installMenu();
      registerIpc();
      createWindow();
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
    persistWindowState();
    stopBackend().finally(() => app.quit());
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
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
