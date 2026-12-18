'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { openSqliteDatabase, verifySqliteIntegrity } = require('../server/database/sqlite');

test('SQLite migrations are repeatable and preserve exact minor-unit values', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'POS offline ü-'));
  const filename = path.join(directory, 'nested folder', 'POS data ü.sqlite');
  let db;

  try {
    db = openSqliteDatabase(filename);
    const migrationCount = db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get().count;
    assert.equal(migrationCount, 2);
    assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
    assert.equal(db.pragma('journal_mode', { simple: true }).toLowerCase(), 'wal');

    const user = db.prepare(
      "INSERT INTO users (name, username, password_hash, role) VALUES (?, ?, ?, 'admin')"
    ).run('Administrator', 'admin', 'test-hash');
    const product = db.prepare(
      `INSERT INTO products (name, sku, cost_price_cents, selling_price_cents)
       VALUES (?, ?, ?, ?)`
    ).run('Shirt', 'SHIRT-1', 12345, 1999);
    assert.equal(product.changes, 1);

    assert.throws(() => {
      db.prepare(
        'INSERT INTO sales (user_id, total_cents) VALUES (?, ?)'
      ).run(user.lastInsertRowid, 2000);
      db.prepare(
        'INSERT INTO sale_items (sale_id, product_id, product_name, sku, quantity, unit_price_cents, unit_cost_cents, line_total_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(9999, product.lastInsertRowid, 'Shirt', 'SHIRT-1', 1, 1999, 12345, 1999);
    }, /FOREIGN KEY constraint failed/);

    assert.equal(
      db.prepare('SELECT selling_price_cents FROM products WHERE id = ?').get(product.lastInsertRowid).selling_price_cents,
      1999
    );
    assert.throws(() => {
      db.prepare('INSERT INTO products (name, sku, cost_price_cents) VALUES (?, ?, ?)').run('Bad', 'BAD-1', 12.5);
    }, /invalid product numeric value/);
    verifySqliteIntegrity(db);
    db.close();
    db = openSqliteDatabase(filename);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM products').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get().count, migrationCount);
  } finally {
    if (db && db.open) db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SQLite transactions roll back all writes on failure', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-sqlite-tx-'));
  const filename = path.join(directory, 'pos.sqlite');
  const db = openSqliteDatabase(filename);

  try {
    const insert = db.transaction(() => {
      db.prepare('INSERT INTO categories (name) VALUES (?)').run('Temporary');
      throw new Error('force rollback');
    });

    assert.throws(() => insert(), /force rollback/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM categories WHERE name = ?').get('Temporary').count, 0);
    verifySqliteIntegrity(db);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
