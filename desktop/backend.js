'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { openSqliteDatabase } = require('../server/database/sqlite');
const { createDesktopApp } = require('../server/desktop-app');

const DATA_DIRECTORIES = ['data', 'backups', 'uploads', 'logs'];

function persistSettings(filename, settings) {
  const temporary = `${filename}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, filename);
}

function loadSettings(userDataPath) {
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
  } else {
    persistSettings(settingsPath, settings);
  }
  if (typeof settings.automaticBackupEnabled !== 'boolean') settings.automaticBackupEnabled = true;
  if (!Number.isInteger(settings.backupRetentionDays)
    || settings.backupRetentionDays < 1 || settings.backupRetentionDays > 3650) {
    settings.backupRetentionDays = 30;
  }
  if (typeof settings.backupDestination !== 'string' || !path.isAbsolute(settings.backupDestination)) {
    settings.backupDestination = path.join(userDataPath, 'backups');
  }
  persistSettings(settingsPath, settings);
  return { settingsPath, settings };
}

function saveWindowBounds(settingsPath, settings, bounds, maximized) {
  if (!bounds || !Number.isInteger(bounds.width) || !Number.isInteger(bounds.height)) return;
  const width = Math.max(900, bounds.width);
  const height = Math.max(650, bounds.height);
  const windowBounds = { width, height, maximized: Boolean(maximized) };
  if (Number.isInteger(bounds.x)) windowBounds.x = bounds.x;
  if (Number.isInteger(bounds.y)) windowBounds.y = bounds.y;
  settings.windowBounds = windowBounds;
  persistSettings(settingsPath, settings);
}

function listen(server) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
}

function requestLocal(port, requestPath) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      host: '127.0.0.1',
      port,
      path: requestPath,
      timeout: 5000,
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        resolve({ statusCode: response.statusCode, body });
      });
    });
    request.on('timeout', () => request.destroy(new Error(`Local request timed out: ${requestPath}`)));
    request.on('error', reject);
  });
}

async function verifyHealth(port) {
  const [health, setup, stylesheet, barcode, settingsPage, printerTestPage] = await Promise.all([
    requestLocal(port, '/api/health'),
    requestLocal(port, '/api/setup/status'),
    requestLocal(port, '/css/app.css'),
    requestLocal(port, '/vendor/jsbarcode/JsBarcode.all.min.js'),
    requestLocal(port, '/settings'),
    requestLocal(port, '/printer-test'),
  ]);
  let healthPayload;
  let setupPayload;
  try {
    healthPayload = JSON.parse(health.body);
    setupPayload = JSON.parse(setup.body);
  } catch {
    throw new Error('Local API returned an invalid readiness response');
  }
  if (health.statusCode !== 200 || healthPayload.status !== 'ok' || healthPayload.db !== 'up') {
    throw new Error('Local API or database health check failed');
  }
  if (setup.statusCode !== 200 || typeof setupPayload.initialized !== 'boolean') {
    throw new Error('First-run setup endpoint did not become ready');
  }
  if (stylesheet.statusCode !== 200 || stylesheet.body.length === 0
    || barcode.statusCode !== 200 || barcode.body.length === 0
    || settingsPage.statusCode !== 200 || !settingsPage.body.includes('/js/pages/settings.js')
    || printerTestPage.statusCode !== 200 || !printerTestPage.body.includes('/js/pages/printer-check.js')) {
    throw new Error('Required local frontend assets did not become ready');
  }
}

async function startDesktopBackend(userDataPath, { jwtSecret } = {}) {
  if (typeof userDataPath !== 'string' || !path.isAbsolute(userDataPath)) {
    throw new TypeError('An absolute application user-data path is required');
  }
  if (typeof jwtSecret !== 'string' || Buffer.byteLength(jwtSecret, 'utf8') < 32) {
    throw new TypeError('A persistent application JWT secret is required');
  }
  fs.mkdirSync(userDataPath, { recursive: true });
  for (const directory of DATA_DIRECTORIES) {
    fs.mkdirSync(path.join(userDataPath, directory), { recursive: true });
  }

  const { settingsPath, settings } = loadSettings(userDataPath);
  const databasePath = path.join(userDataPath, 'data', 'pos.sqlite');
  const db = openSqliteDatabase(databasePath);
  let server;
  try {
    const app = createDesktopApp({ db, jwtSecret });
    server = http.createServer(app);
    await listen(server);
    app.locals.httpServer = server;
    const port = server.address().port;
    await verifyHealth(port);

    let shutdownPromise;
    return {
      app,
      db,
      server,
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      databasePath,
      settingsPath,
      settings,
      saveWindowBounds(bounds, maximized) {
        saveWindowBounds(settingsPath, settings, bounds, maximized);
      },
      updateRuntimeSettings(updates) {
        Object.assign(settings, updates);
        persistSettings(settingsPath, settings);
      },
      shutdown() {
        if (!shutdownPromise) {
          shutdownPromise = new Promise((resolve, reject) => {
            server.close((error) => {
              let databaseError = null;
              try {
                db.close();
              } catch (closeError) {
                databaseError = closeError;
              }
              if (error || databaseError) reject(error || databaseError);
              else resolve();
            });
            if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
          });
        }
        return shutdownPromise;
      },
    };
  } catch (error) {
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (db.open) db.close();
    throw error;
  }
}

module.exports = { startDesktopBackend };
