'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'database', 'migrations', 'sqlite');

function openSqliteDatabase(filename) {
  if (typeof filename !== 'string' || filename.trim() === '') {
    throw new TypeError('A SQLite database filename is required');
  }

  fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });

  const db = new Database(filename);
  try {
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
      )
    `);

    const applied = new Set(
      db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version)
    );
    const migrations = fs.readdirSync(MIGRATIONS_DIR)
      .filter((name) => /^\d+_.+\.sql$/.test(name))
      .sort();

    for (const migration of migrations) {
      if (applied.has(migration)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, migration), 'utf8');
      db.transaction(() => {
        db.exec(sql);
        db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(migration);
      }).immediate();
    }

    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function verifySqliteIntegrity(db) {
  const integrity = db.pragma('integrity_check');
  const foreignKeys = db.pragma('foreign_key_check');
  if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok' || foreignKeys.length) {
    throw new Error('SQLite integrity verification failed');
  }
}

module.exports = { openSqliteDatabase, verifySqliteIntegrity };
