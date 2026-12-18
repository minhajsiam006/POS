'use strict';

const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { openSqliteDatabase, verifySqliteIntegrity } = require('../server/database/sqlite');

const FORMAT_VERSION = 1;
const MIGRATIONS_DIR = path.join(__dirname, '..', 'database', 'migrations', 'sqlite');

function secureBackupDirectory(directory) {
  if (process.platform !== 'win32') {
    fs.chmodSync(directory, 0o700);
    return;
  }
  const systemDirectory = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const identity = execFileSync(path.join(systemDirectory, 'whoami.exe'), [
    '/user',
    '/fo',
    'csv',
    '/nh',
  ], { encoding: 'utf8' });
  const sid = identity.match(/S-1-\d+(?:-\d+)+/);
  if (!sid) throw new Error('Could not determine the current Windows user for backup permissions');
  execFileSync(path.join(systemDirectory, 'icacls.exe'), [
    directory,
    '/inheritance:r',
    '/grant:r',
    `*${sid[0]}:(OI)(CI)F`,
    '/T',
  ], { stdio: 'pipe' });
}

function hashFile(filename) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const descriptor = fs.openSync(filename, 'r');
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
}

function listFiles(root, current = root) {
  const files = [];
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const absolute = path.join(current, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Backup contents cannot include symbolic links');
    if (entry.isDirectory()) {
      files.push(...listFiles(root, absolute));
    } else if (entry.isFile()) {
      files.push(path.relative(root, absolute).split(path.sep).join('/'));
    } else {
      throw new Error('Backup contents contain an unsupported filesystem entry');
    }
  }
  return files.sort();
}

function copyDirectory(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  if (!fs.existsSync(source)) return;
  const sourceStat = fs.lstatSync(source);
  if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) {
    throw new Error('Uploads must be stored in a regular directory');
  }
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Uploads cannot contain symbolic links');
    if (entry.isDirectory()) copyDirectory(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
    else throw new Error('Uploads contain an unsupported filesystem entry');
  }
}

function readJson(filename, label) {
  try {
    const value = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label} must contain a JSON object`);
    }
    return value;
  } catch (error) {
    throw new Error(`Could not read ${label}: ${error.message}`);
  }
}

function verifyDatabaseFile(filename) {
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    verifySqliteIntegrity(db);
    const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
    return migrations.map((row) => row.version);
  } finally {
    db.close();
  }
}

function safeBackupPath(root, relativePath) {
  if (typeof relativePath !== 'string' || path.isAbsolute(relativePath)) {
    throw new Error('Backup manifest contains an invalid path');
  }
  const normalized = relativePath.replace(/\//g, path.sep);
  const absolute = path.resolve(root, normalized);
  if (!absolute.startsWith(`${path.resolve(root)}${path.sep}`)) {
    throw new Error('Backup manifest path escapes the backup directory');
  }
  return absolute;
}

function verifyBackup(backupPath) {
  const root = path.resolve(backupPath);
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Backup path must be a directory');
  const manifestPath = path.join(root, 'manifest.json');
  const manifest = readJson(manifestPath, 'backup manifest');
  if (manifest.formatVersion !== FORMAT_VERSION
    || !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    throw new Error('Backup format is unsupported or incomplete');
  }

  const actualFiles = listFiles(root).filter((file) => file !== 'manifest.json');
  const expectedFiles = Object.keys(manifest.files).sort();
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error('Backup file inventory does not match its manifest');
  }
  for (const relativePath of expectedFiles) {
    const entry = manifest.files[relativePath];
    if (!entry || !/^[a-f0-9]{64}$/.test(entry.sha256) || !Number.isSafeInteger(entry.size)) {
      throw new Error(`Backup manifest entry is invalid: ${relativePath}`);
    }
    const filename = safeBackupPath(root, relativePath);
    const stat = fs.statSync(filename);
    if (!stat.isFile() || stat.size !== entry.size || hashFile(filename) !== entry.sha256) {
      throw new Error(`Backup integrity verification failed: ${relativePath}`);
    }
  }
  const database = safeBackupPath(root, 'data/pos.sqlite');
  const settings = safeBackupPath(root, 'settings.json');
  const uploads = safeBackupPath(root, 'uploads');
  if (!manifest.files['data/pos.sqlite'] || !manifest.files['settings.json']) {
    throw new Error('Backup is missing the database or settings file');
  }
  if (!fs.lstatSync(uploads).isDirectory()) throw new Error('Backup uploads directory is missing');
  readJson(settings, 'backup settings');
  const actualMigrations = verifyDatabaseFile(database);
  if (!Array.isArray(manifest.schemaMigrations)
    || JSON.stringify(actualMigrations) !== JSON.stringify(manifest.schemaMigrations)) {
    throw new Error('Backup schema metadata does not match the database');
  }
  return { manifest, database, settings, uploads };
}

function currentMigrations() {
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+_.+\.sql$/.test(name))
    .sort();
}

function prepareBackupRestore({ backupPath, userDataPath }) {
  if (typeof userDataPath !== 'string' || !path.isAbsolute(userDataPath)) {
    throw new TypeError('An absolute application user-data path is required');
  }
  const verified = verifyBackup(backupPath);
  const supported = new Set(currentMigrations());
  if (verified.manifest.schemaMigrations.some((migration) => !supported.has(migration))) {
    throw new Error('Backup was created by a newer or incompatible database schema');
  }

  const staging = fs.mkdtempSync(path.join(userDataPath, '.pos-restore-'));
  try {
    secureBackupDirectory(staging);
    fs.mkdirSync(path.join(staging, 'data'), { recursive: true });
    fs.copyFileSync(verified.database, path.join(staging, 'data', 'pos.sqlite'));
    fs.copyFileSync(verified.settings, path.join(staging, 'settings.json'));
    copyDirectory(verified.uploads, path.join(staging, 'uploads'));

    const stagedDatabase = path.join(staging, 'data', 'pos.sqlite');
    const db = openSqliteDatabase(stagedDatabase);
    try {
      verifySqliteIntegrity(db);
      const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
        .map((row) => row.version);
      if (JSON.stringify(applied) !== JSON.stringify(currentMigrations())) {
        throw new Error('Backup database could not be upgraded to the current schema');
      }
      db.pragma('wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }
    return { staging, manifest: verified.manifest };
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function installBackupRestore({ staging, userDataPath }) {
  if (typeof staging !== 'string' || !path.isAbsolute(staging)
    || path.resolve(path.dirname(staging)) !== path.resolve(userDataPath)
    || !path.basename(staging).startsWith('.pos-restore-')) {
    throw new TypeError('Restore staging directory is invalid');
  }
  const previous = path.join(staging, 'previous');
  fs.mkdirSync(previous);
  const targets = [
    { staged: path.join(staging, 'data', 'pos.sqlite'), target: path.join(userDataPath, 'data', 'pos.sqlite') },
    { staged: path.join(staging, 'settings.json'), target: path.join(userDataPath, 'settings.json') },
    { staged: path.join(staging, 'uploads'), target: path.join(userDataPath, 'uploads') },
  ];
  const sidecars = [
    path.join(userDataPath, 'data', 'pos.sqlite-wal'),
    path.join(userDataPath, 'data', 'pos.sqlite-shm'),
  ];
  const moved = [];
  const installed = [];
  try {
    for (const [index, target] of targets.entries()) {
      if (fs.existsSync(target.target)) {
        const oldPath = path.join(previous, String(index));
        fs.renameSync(target.target, oldPath);
        moved.push({ target: target.target, oldPath });
      }
    }
    for (const [index, sidecar] of sidecars.entries()) {
      if (fs.existsSync(sidecar)) {
        const oldPath = path.join(previous, `sidecar-${index}`);
        fs.renameSync(sidecar, oldPath);
        moved.push({ target: sidecar, oldPath });
      }
    }
    for (const target of targets) {
      fs.renameSync(target.staged, target.target);
      installed.push(target.target);
    }
  } catch (error) {
    const recoveryErrors = [];
    for (const target of installed.reverse()) {
      try {
        fs.rmSync(target, { recursive: true, force: true });
      } catch (recoveryError) {
        recoveryErrors.push(recoveryError.message);
      }
    }
    for (const entry of moved.reverse()) {
      try {
        if (fs.existsSync(entry.oldPath)) fs.renameSync(entry.oldPath, entry.target);
      } catch (recoveryError) {
        recoveryErrors.push(recoveryError.message);
      }
    }
    if (recoveryErrors.length === 0) {
      fs.rmSync(staging, { recursive: true, force: true });
    } else {
      throw new Error(
        `Could not install the verified backup, and automatic rollback was incomplete. Recovery files remain in ${staging}. Installation error: ${error.message}. Rollback errors: ${recoveryErrors.join('; ')}`
      );
    }
    throw new Error(`Could not install the verified backup; previous application data was restored: ${error.message}`);
  }
  fs.rmSync(staging, { recursive: true, force: true });
}

function pruneBackups({ destinationParent, retentionDays, now = new Date() }) {
  if (typeof destinationParent !== 'string' || !path.isAbsolute(destinationParent)) {
    throw new TypeError('An absolute backup destination directory is required');
  }
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new RangeError('Backup retention must be between 1 and 3650 days');
  }
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError('A valid backup-retention date is required');
  }
  if (!fs.existsSync(destinationParent)) return [];

  const cutoff = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;
  const expired = [];
  for (const entry of fs.readdirSync(destinationParent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^POS-Backup-/.test(entry.name)) continue;
    const candidate = path.resolve(destinationParent, entry.name);
    if (path.dirname(candidate) !== path.resolve(destinationParent)) continue;
    const manifestPath = path.join(candidate, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath, 'backup manifest');
    const created = Date.parse(manifest.createdAt);
    if (!Number.isFinite(created)) throw new Error(`Backup has an invalid creation date: ${candidate}`);
    if (created < cutoff) expired.push(candidate);
  }
  for (const candidate of expired) fs.rmSync(candidate, { recursive: true });
  return expired;
}

async function createBackup({ db, userDataPath, destinationParent, appVersion = 'unknown', now = new Date() }) {
  if (!db || typeof db.backup !== 'function') throw new TypeError('An open SQLite database is required');
  if (typeof userDataPath !== 'string' || !path.isAbsolute(userDataPath)) {
    throw new TypeError('An absolute application user-data path is required');
  }
  if (typeof destinationParent !== 'string' || !path.isAbsolute(destinationParent)) {
    throw new TypeError('An absolute backup destination directory is required');
  }
  const sourceSettings = path.join(userDataPath, 'settings.json');
  const sourceUploads = path.join(userDataPath, 'uploads');
  if (!fs.existsSync(sourceSettings)) throw new Error('Application settings file is missing');
  const settingsStat = fs.lstatSync(sourceSettings);
  if (!settingsStat.isFile() || settingsStat.isSymbolicLink()) {
    throw new Error('Application settings must be a regular file');
  }

  fs.mkdirSync(destinationParent, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const backupName = `POS-Backup-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
  const staging = fs.mkdtempSync(path.join(destinationParent, '.pos-backup-'));
  const finalPath = path.join(destinationParent, backupName);

  try {
    secureBackupDirectory(staging);
    const databaseDirectory = path.join(staging, 'data');
    fs.mkdirSync(databaseDirectory, { recursive: true });
    await db.backup(path.join(databaseDirectory, 'pos.sqlite'));
    fs.copyFileSync(sourceSettings, path.join(staging, 'settings.json'));
    copyDirectory(sourceUploads, path.join(staging, 'uploads'));

    const schemaMigrations = verifyDatabaseFile(path.join(databaseDirectory, 'pos.sqlite'));
    const files = {};
    for (const relativePath of listFiles(staging)) {
      const filename = path.join(staging, relativePath);
      files[relativePath.split(path.sep).join('/')] = {
        size: fs.statSync(filename).size,
        sha256: hashFile(filename),
      };
    }
    fs.writeFileSync(path.join(staging, 'manifest.json'), `${JSON.stringify({
      formatVersion: FORMAT_VERSION,
      appVersion,
      createdAt: now.toISOString(),
      schemaMigrations,
      files,
    }, null, 2)}\n`, { flag: 'wx' });
    verifyBackup(staging);
    fs.renameSync(staging, finalPath);
    return { path: finalPath, manifest: readJson(path.join(finalPath, 'manifest.json'), 'backup manifest') };
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

module.exports = {
  createBackup,
  installBackupRestore,
  prepareBackupRestore,
  pruneBackups,
  verifyBackup,
};
