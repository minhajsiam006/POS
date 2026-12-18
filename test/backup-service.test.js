'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { openSqliteDatabase } = require('../server/database/sqlite');
const {
  createBackup,
  installBackupRestore,
  prepareBackupRestore,
  pruneBackups,
  verifyBackup,
} = require('../desktop/backup-service');

test('backup captures a consistent SQLite snapshot, settings, and uploads with integrity metadata', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-backup-test-'));
  const userDataPath = path.join(root, 'appdata');
  const db = openSqliteDatabase(path.join(userDataPath, 'data', 'pos.sqlite'));
  const destinationParent = path.join(root, 'external-drive');
  try {
    fs.mkdirSync(path.join(userDataPath, 'uploads', 'products'), { recursive: true });
    fs.writeFileSync(path.join(userDataPath, 'settings.json'), JSON.stringify({ windowBounds: { width: 1200, height: 800 } }));
    fs.writeFileSync(path.join(userDataPath, 'jwt-secret.bin'), crypto.randomBytes(64));
    fs.writeFileSync(path.join(userDataPath, 'uploads', 'products', 'shirt.jpg'), Buffer.from('image-bytes'));
    db.prepare('INSERT INTO categories (name, description) VALUES (?, ?)').run('Shirts', 'Imported test data');

    const result = await createBackup({
      db,
      userDataPath,
      destinationParent,
      appVersion: '1.0.0-test',
      now: new Date('2026-01-02T03:04:05.000Z'),
    });
    const verified = verifyBackup(result.path);
    assert.equal(verified.manifest.appVersion, '1.0.0-test');
    assert.deepEqual(verified.manifest.schemaMigrations, [
      '001_initial.sql',
      '002_integer_money_limits.sql',
      '003_app_settings.sql',
      '004_import_runs.sql',
    ]);
    assert.equal(fs.readFileSync(path.join(verified.uploads, 'products', 'shirt.jpg'), 'utf8'), 'image-bytes');
    assert.equal(fs.existsSync(path.join(result.path, 'jwt-secret.bin')), false);

    db.prepare('DELETE FROM categories WHERE name = ?').run('Shirts');
    const backupDb = openSqliteDatabase(verified.database);
    try {
      assert.equal(backupDb.prepare('SELECT name FROM categories WHERE name = ?').get('Shirts').name, 'Shirts');
    } finally {
      backupDb.close();
    }
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('backup verification rejects modified files and path traversal in the manifest', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-backup-test-'));
  const userDataPath = path.join(root, 'appdata');
  const db = openSqliteDatabase(path.join(userDataPath, 'data', 'pos.sqlite'));
  try {
    fs.writeFileSync(path.join(userDataPath, 'settings.json'), '{}');
    const { path: backupPath } = await createBackup({
      db,
      userDataPath,
      destinationParent: path.join(root, 'backups'),
    });
    fs.writeFileSync(path.join(backupPath, 'settings.json'), '{"changed":true}');
    assert.throws(() => verifyBackup(backupPath), /integrity verification failed/);

    const manifestPath = path.join(backupPath, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.files['../outside'] = { size: 0, sha256: '0'.repeat(64) };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyBackup(backupPath), /inventory does not match/);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('restore validates a staged database and replaces business files without replacing the app secret', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-backup-test-'));
  const userDataPath = path.join(root, 'appdata');
  const databasePath = path.join(userDataPath, 'data', 'pos.sqlite');
  const db = openSqliteDatabase(databasePath);
  try {
    fs.mkdirSync(path.join(userDataPath, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(userDataPath, 'settings.json'), JSON.stringify({ shop: 'Original' }));
    fs.writeFileSync(path.join(userDataPath, 'jwt-secret.bin'), 'keep-this-secret');
    fs.writeFileSync(path.join(userDataPath, 'uploads', 'product.jpg'), 'original-image');
    db.prepare('INSERT INTO categories (name, description) VALUES (?, ?)').run('Original category', '');
    const backup = await createBackup({
      db,
      userDataPath,
      destinationParent: path.join(root, 'backups'),
    });

    db.prepare('DELETE FROM categories').run();
    fs.writeFileSync(path.join(userDataPath, 'settings.json'), JSON.stringify({ shop: 'Changed' }));
    fs.writeFileSync(path.join(userDataPath, 'uploads', 'product.jpg'), 'changed-image');
    const restore = prepareBackupRestore({ backupPath: backup.path, userDataPath });
    db.close();
    installBackupRestore({ staging: restore.staging, userDataPath });

    const restoredDb = openSqliteDatabase(databasePath);
    try {
      assert.equal(
        restoredDb.prepare('SELECT name FROM categories WHERE name = ?').get('Original category').name,
        'Original category'
      );
    } finally {
      restoredDb.close();
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userDataPath, 'settings.json'), 'utf8')), { shop: 'Original' });
    assert.equal(fs.readFileSync(path.join(userDataPath, 'uploads', 'product.jpg'), 'utf8'), 'original-image');
    assert.equal(fs.readFileSync(path.join(userDataPath, 'jwt-secret.bin'), 'utf8'), 'keep-this-secret');
  } finally {
    if (db.open) db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('failed restore installation rolls back the database, settings, and uploads', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-backup-test-'));
  const userDataPath = path.join(root, 'appdata');
  const databasePath = path.join(userDataPath, 'data', 'pos.sqlite');
  const db = openSqliteDatabase(databasePath);
  try {
    fs.mkdirSync(path.join(userDataPath, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(userDataPath, 'settings.json'), JSON.stringify({ shop: 'At backup' }));
    fs.writeFileSync(path.join(userDataPath, 'uploads', 'product.jpg'), 'at-backup');
    db.prepare('INSERT INTO categories (name, description) VALUES (?, ?)').run('At backup', '');
    const backup = await createBackup({
      db,
      userDataPath,
      destinationParent: path.join(root, 'backups'),
    });

    fs.writeFileSync(path.join(userDataPath, 'settings.json'), JSON.stringify({ shop: 'Current' }));
    fs.writeFileSync(path.join(userDataPath, 'uploads', 'product.jpg'), 'current');
    db.prepare('INSERT INTO categories (name, description) VALUES (?, ?)').run('Current', '');
    const restore = prepareBackupRestore({ backupPath: backup.path, userDataPath });
    fs.rmSync(path.join(restore.staging, 'settings.json'));
    db.close();

    assert.throws(
      () => installBackupRestore({ staging: restore.staging, userDataPath }),
      /previous application data was restored/
    );

    const recoveredDb = openSqliteDatabase(databasePath);
    try {
      assert.equal(recoveredDb.prepare('SELECT 1 FROM categories WHERE name = ?').get('Current') != null, true);
      assert.equal(recoveredDb.prepare('SELECT 1 FROM categories WHERE name = ?').get('At backup') != null, true);
    } finally {
      recoveredDb.close();
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userDataPath, 'settings.json'), 'utf8')), { shop: 'Current' });
    assert.equal(fs.readFileSync(path.join(userDataPath, 'uploads', 'product.jpg'), 'utf8'), 'current');
    assert.equal(fs.existsSync(restore.staging), false);
  } finally {
    if (db.open) db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('backup retention removes only expired application backup directories', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-backup-test-'));
  const userDataPath = path.join(root, 'appdata');
  const db = openSqliteDatabase(path.join(userDataPath, 'data', 'pos.sqlite'));
  const destinationParent = path.join(root, 'backups');
  const now = new Date('2026-03-01T00:00:00.000Z');
  try {
    fs.writeFileSync(path.join(userDataPath, 'settings.json'), '{}');
    const expired = await createBackup({
      db,
      userDataPath,
      destinationParent,
      now: new Date('2025-01-01T00:00:00.000Z'),
    });
    const retained = await createBackup({ db, userDataPath, destinationParent, now });
    const unrelated = path.join(destinationParent, 'POS-Backup-unrelated');
    fs.mkdirSync(unrelated);

    assert.deepEqual(pruneBackups({ destinationParent, retentionDays: 30, now }), [expired.path]);
    assert.equal(fs.existsSync(expired.path), false);
    assert.equal(fs.existsSync(retained.path), true);
    assert.equal(fs.existsSync(unrelated), true);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
