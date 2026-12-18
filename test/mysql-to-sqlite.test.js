'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { openSqliteDatabase, verifySqliteIntegrity } = require('../server/database/sqlite');
const { migrateMysqlToSqlite } = require('../server/database/mysql-to-sqlite');

function sourceFixture(overrides = {}) {
  const rows = {
    users: [{
      id: 2, name: 'Owner', username: 'owner', email: 'owner@example.test',
      password_hash: '$2a$12$stored-hash', role: 'admin', is_active: 1, token_version: 3,
      last_login_at: '2026-12-18 10:00:00', created_at: '2026-01-01 09:00:00',
      updated_at: '2026-12-18 10:00:00',
    }],
    categories: [{
      id: 4, name: 'Clothing', description: 'Clothing products',
      created_at: '2026-01-01 09:00:00', updated_at: '2026-01-01 09:00:00',
    }],
    expense_categories: [{ id: 3, name: 'Rent', created_at: '2026-01-01 09:00:00' }],
    products: [{
      id: 10, category_id: 4, name: 'Shirt', sku: 'SHIRT-1', barcode: '2001234567893',
      unit: 'pcs', cost_price: '12.34', selling_price: '19.99', stock_quantity: 1,
      reorder_level: 5, is_active: 1, created_at: '2026-01-01 09:00:00',
      updated_at: '2026-12-18 10:00:00',
    }],
    sales: [{
      id: 20, invoice_no: 'INV-261218-000020', user_id: 2, customer_name: 'Guest',
      customer_phone: null, subtotal: '19.99', discount_type: 'percent', discount_value: '7.25',
      discount_amount: '1.45', tax_rate: '5.00', tax_amount: '0.93', total: '19.47',
      total_cost: '12.34', payment_method: 'cash', amount_paid: '20.00',
      change_due: '0.53', status: 'completed', note: null, voided_by: null,
      voided_at: null, void_reason: null, created_at: '2026-12-18 10:00:00',
    }],
    sale_items: [{
      id: 30, sale_id: 20, product_id: 10, product_name: 'Shirt', sku: 'SHIRT-1',
      quantity: 1, unit_price: '19.99', unit_cost: '12.34', discount: '0.00', line_total: '19.99',
    }],
    stock_movements: [
      {
        id: 40, product_id: 10, user_id: 2, type: 'initial', quantity: 2,
        stock_before: 0, stock_after: 2, unit_cost: '12.34', sale_id: null,
        note: 'Opening stock', created_at: '2026-01-01 09:00:00',
      },
      {
        id: 41, product_id: 10, user_id: 2, type: 'sale', quantity: -1,
        stock_before: 2, stock_after: 1, unit_cost: '12.34', sale_id: 20,
        note: null, created_at: '2026-12-18 10:00:00',
      },
    ],
    expenses: [{
      id: 50, category_id: 3, user_id: 2, title: 'Rent', amount: '3.25',
      expense_date: '2026-12-18', payment_method: 'cash', reference: 'R-1',
      note: null, created_at: '2026-12-18 09:00:00', updated_at: '2026-12-18 09:00:00',
    }],
    ...overrides,
  };
  const statements = [];
  return {
    rows,
    statements,
    inTransaction: false,
    async query(sql) {
      statements.push(sql);
      if (sql === 'SET TRANSACTION READ ONLY') return [{ affectedRows: 0 }];
      const table = Object.keys(rows).find((name) => sql.includes(`FROM ${name} `));
      if (!table) throw new Error(`Unexpected source query: ${sql}`);
      return [rows[table]];
    },
    async beginTransaction() { this.inTransaction = true; },
    async commit() { this.inTransaction = false; },
    async rollback() { this.inTransaction = false; },
  };
}

function withDatabase(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-import-'));
  const db = openSqliteDatabase(path.join(directory, 'destination.sqlite'));
  return Promise.resolve()
    .then(() => run(db, directory))
    .finally(() => {
      if (db.open) db.close();
      fs.rmSync(directory, { recursive: true, force: true });
    });
}

test('MySQL import preserves IDs and validates record counts and exact financial totals', async () => {
  await withDatabase(async (destination) => {
    const source = sourceFixture();
    const result = await migrateMysqlToSqlite({
      source,
      destination,
      sourceKey: 'mysql://127.0.0.1:3306/pos_db',
      shopSettings: { name: 'Shop', currency: '৳', currencyCode: 'BDT' },
    });

    assert.equal(source.statements[0], 'SET TRANSACTION READ ONLY');
    assert.equal(source.inTransaction, false);
    assert.deepEqual(result.recordCounts, {
      users: 1, categories: 1, expense_categories: 1, products: 1,
      sales: 1, sale_items: 1, stock_movements: 2, expenses: 1,
    });
    assert.equal(result.financialTotalsCents.sale_total_cents, '1947');
    assert.equal(result.financialTotalsCents.expense_cents, '325');
    assert.equal(destination.prepare('SELECT id FROM users').get().id, 2);
    assert.equal(destination.prepare('SELECT id FROM products').get().id, 10);
    assert.equal(destination.prepare('SELECT id FROM sales').get().id, 20);
    assert.equal(destination.prepare('SELECT selling_price_cents FROM products').get().selling_price_cents, 1999);
    assert.equal(destination.prepare('SELECT discount_value_scaled FROM sales').get().discount_value_scaled, 725);
    assert.equal(JSON.parse(destination.prepare("SELECT value FROM app_settings WHERE key = 'shop'").get().value).currencyCode, 'BDT');
    verifySqliteIntegrity(destination);

    const readsBeforeRepeat = source.statements.length;
    await assert.rejects(
      migrateMysqlToSqlite({
        source,
        destination,
        sourceKey: 'mysql://127.0.0.1:3306/pos_db',
      }),
      /already been imported/
    );
    assert.equal(source.statements.length, readsBeforeRepeat);
  });
});

test('failed MySQL import rolls back destination writes and leaves seed data intact', async () => {
  await withDatabase(async (destination) => {
    const source = sourceFixture({
      products: [{
        ...sourceFixture().rows.products[0],
        category_id: 999,
      }],
    });

    await assert.rejects(
      migrateMysqlToSqlite({ source, destination, sourceKey: 'mysql://source/pos' }),
      /FOREIGN KEY constraint failed/
    );
    assert.equal(destination.prepare('SELECT COUNT(*) AS count FROM users').get().count, 0);
    assert.equal(destination.prepare('SELECT COUNT(*) AS count FROM products').get().count, 0);
    assert.equal(destination.prepare('SELECT COUNT(*) AS count FROM data_imports').get().count, 0);
    assert.equal(destination.prepare("SELECT COUNT(*) AS count FROM categories WHERE name = 'General'").get().count, 1);
    verifySqliteIntegrity(destination);
  });
});
