'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { startDesktopBackend } = require('../desktop/backend');

test('desktop backend binds loopback, initializes AppData, and retains secrets across restarts', async () => {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-desktop-runtime-'));
  const jwtSecret = crypto.randomBytes(48).toString('hex');
  let backend;
  try {
    backend = await startDesktopBackend(userDataPath, { jwtSecret });
    assert.equal(backend.server.address().address, '127.0.0.1');
    assert.equal(backend.server.address().port, backend.port);
    assert.equal((await (await fetch(`${backend.baseUrl}/api/health`)).json()).db, 'up');
    assert.ok(fs.existsSync(path.join(userDataPath, 'data', 'pos.sqlite')));
    for (const directory of ['backups', 'uploads', 'logs']) {
      assert.ok(fs.statSync(path.join(userDataPath, directory)).isDirectory());
    }
    backend.saveWindowBounds({ x: 10, y: 20, width: 1200, height: 800 }, false);
    await backend.shutdown();
    backend = null;

    backend = await startDesktopBackend(userDataPath, { jwtSecret });
    assert.deepEqual(backend.settings.windowBounds, {
      width: 1200,
      height: 800,
      maximized: false,
      x: 10,
      y: 20,
    });
  } finally {
    if (backend) await backend.shutdown();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  }
});

test('desktop backend refuses malformed persistent settings rather than replacing them', async () => {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-desktop-runtime-'));
  const settingsPath = path.join(userDataPath, 'settings.json');
  fs.writeFileSync(settingsPath, '{invalid');
  try {
    await assert.rejects(
      startDesktopBackend(userDataPath, { jwtSecret: crypto.randomBytes(48).toString('hex') }),
      /Could not read application settings/
    );
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), '{invalid');
  } finally {
    fs.rmSync(userDataPath, { recursive: true, force: true });
  }
});
