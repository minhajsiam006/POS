'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { openSqliteDatabase, verifySqliteIntegrity } = require('../server/database/sqlite');
const { createSqliteCommerce, CommerceError } = require('../server/database/sqlite-commerce');

function createFixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-commerce-'));
  const db = openSqliteDatabase(path.join(directory, 'pos.sqlite'));
  const userId = Number(db.prepare(
    "INSERT INTO users (name, username, password_hash, role) VALUES ('Admin', 'admin', 'hash', 'admin')"
  ).run().lastInsertRowid);
  const addProduct = (name, sku, stock) => Number(db.prepare(
    `INSERT INTO products
      (name, sku, selling_price_cents, cost_price_cents, stock_quantity)
     VALUES (?, ?, 2500, 1000, ?)`
  ).run(name, sku, stock).lastInsertRowid);
  return { db, directory, userId, addProduct, commerce: createSqliteCommerce(db) };
}

test('checkout writes exact totals, stock movements, and sale items atomically', () => {
  const f = createFixture();
  try {
    const productId = f.addProduct('Shirt', 'SHIRT-1', 5);
    const sale = f.commerce.checkout({
      userId: f.userId,
      items: [
        { productId, quantity: 1, discountCents: 50 },
        { productId, quantity: 1, discountCents: 50 },
      ],
      discountType: 'percent',
      discountValueScaled: 725,
      taxRateScaled: 500,
      paymentMethod: 'cash',
      amountPaidCents: 5000,
    });

    assert.equal(sale.subtotalCents, 4900);
    assert.equal(sale.discountCents, 355);
    assert.equal(sale.taxCents, 227);
    assert.equal(sale.totalCents, 4772);
    assert.equal(sale.paidCents, 5000);
    assert.match(sale.invoiceNo, /^INV-\d{6}-\d{6}$/);
    assert.equal(f.db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(productId).stock_quantity, 3);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sale_items WHERE sale_id = ?').get(sale.id).count, 1);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM stock_movements WHERE sale_id = ?').get(sale.id).count, 1);
    verifySqliteIntegrity(f.db);
  } finally {
    f.db.close();
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});

test('failed checkout and stock adjustment roll back every affected record', () => {
  const f = createFixture();
  try {
    const availableId = f.addProduct('Available', 'AVAILABLE', 4);
    const lowStockId = f.addProduct('Low stock', 'LOW', 1);
    assert.throws(() => f.commerce.checkout({
      userId: f.userId,
      items: [{ productId: availableId, quantity: 2 }, { productId: lowStockId, quantity: 2 }],
    }), (error) => error instanceof CommerceError && error.status === 409);

    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sales').get().count, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get().count, 0);
    assert.equal(f.db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(availableId).stock_quantity, 4);

    assert.throws(() => f.commerce.adjustStock(
      f.userId,
      'damage',
      [{ productId: availableId, quantity: 1 }, { productId: lowStockId, quantity: 2 }]
    ), (error) => error instanceof CommerceError && error.status === 400);
    assert.equal(f.db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(availableId).stock_quantity, 4);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get().count, 0);

    f.commerce.adjustStock(f.userId, 'purchase', [
      { productId: availableId, quantity: 1, unitCostCents: 1500 },
    ], null, false);
    assert.equal(f.db.prepare('SELECT cost_price_cents FROM products WHERE id = ?').get(availableId).cost_price_cents, 1000);
    f.commerce.adjustStock(f.userId, 'purchase', [
      { productId: availableId, quantity: 1, unitCostCents: 1500 },
    ], null, true);
    assert.equal(f.db.prepare('SELECT cost_price_cents FROM products WHERE id = ?').get(availableId).cost_price_cents, 1500);
  } finally {
    f.db.close();
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});

test('voiding a completed sale restores stock once and records the reversal', () => {
  const f = createFixture();
  try {
    const productId = f.addProduct('Shirt', 'SHIRT-1', 5);
    const sale = f.commerce.checkout({
      userId: f.userId,
      items: [{ productId, quantity: 2 }],
      paymentMethod: 'cash',
    });
    assert.equal(f.db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(productId).stock_quantity, 3);

    const result = f.commerce.voidSale(sale.id, f.userId, 'Customer return');
    assert.deepEqual(result, { id: sale.id, restoredProductCount: 1 });
    assert.equal(f.db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(productId).stock_quantity, 5);
    assert.equal(f.db.prepare('SELECT status FROM sales WHERE id = ?').get(sale.id).status, 'void');
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM stock_movements WHERE sale_id = ?').get(sale.id).count, 2);
    assert.throws(() => f.commerce.voidSale(sale.id, f.userId, 'Duplicate'), /already void/);
    verifySqliteIntegrity(f.db);
  } finally {
    f.db.close();
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});
