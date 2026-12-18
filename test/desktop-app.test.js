'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { openSqliteDatabase } = require('../server/database/sqlite');
const { createDesktopApp } = require('../server/desktop-app');
const bcrypt = require('bcryptjs');

async function withDesktopApp(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-desktop-api-'));
  const db = openSqliteDatabase(path.join(directory, 'pos.sqlite'));
  const app = createDesktopApp({ db, jwtSecret: crypto.randomBytes(48).toString('hex') });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  app.locals.httpServer = server;
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    await run({ app, baseUrl, db });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('first-run setup creates one admin and supports offline login and settings', async () => {
  await withDesktopApp(async ({ baseUrl, db }) => {
    const setupPage = await fetch(`${baseUrl}/setup`);
    assert.equal(setupPage.status, 200);
    assert.match(await setupPage.text(), /Create administrator and continue/);

    const statusResponse = await fetch(`${baseUrl}/api/setup/status`);
    assert.equal(statusResponse.status, 200);
    assert.deepEqual(await statusResponse.json(), { initialized: false });

    const setupResponse = await fetch(`${baseUrl}/api/setup/initialize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopName: 'Local Shop',
        shopAddress: 'Main Road',
        contactNumber: '0123456789',
        adminName: 'Owner',
        adminUsername: 'owner',
        adminPassword: 'local-secret-123',
        currency: '৳',
        currencyCode: 'BDT',
        receiptWidth: 58,
      }),
    });
    assert.equal(setupResponse.status, 201);
    assert.equal((await setupResponse.json()).initialized, true);

    const duplicateSetup = await fetch(`${baseUrl}/api/setup/initialize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopName: 'Other', adminName: 'Other', adminUsername: 'other',
        adminPassword: 'another-password-1',
      }),
    });
    assert.equal(duplicateSetup.status, 409);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'local-secret-123' }),
    });
    assert.equal(login.status, 200);
    const auth = await login.json();
    assert.equal(auth.user.role, 'admin');
    assert.equal('password_hash' in auth.user, false);

    const me = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.username, 'owner');

    const settings = await fetch(`${baseUrl}/api/settings`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    const shop = (await settings.json()).data;
    assert.equal(shop.name, 'Local Shop');
    assert.equal(shop.currencyCode, 'BDT');
    assert.equal(shop.receiptWidth, 58);

    const categoryResponse = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify({ name: 'Clothing' }),
    });
    assert.equal(categoryResponse.status, 201);
    const category = (await categoryResponse.json()).data;

    const productResponse = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify({
        name: 'Blue Shirt',
        sku: 'SHIRT-001',
        barcode: '2001234567893',
        category_id: category.id,
        unit: 'pcs',
        cost_price: '12.34',
        selling_price: '19.99',
        initial_stock: 3,
        reorder_level: 2,
        is_active: true,
      }),
    });
    assert.equal(productResponse.status, 201);
    const product = (await productResponse.json()).data;
    assert.equal(product.cost_price, 12.34);
    assert.equal(product.selling_price, 19.99);
    assert.equal(product.stock_quantity, 3);
    assert.equal(product.category_name, 'Clothing');

    const lookup = await fetch(`${baseUrl}/api/products/lookup/SHIRT-001`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    assert.equal((await lookup.json()).data.id, product.id);

    const updateProduct = await fetch(`${baseUrl}/api/products/${product.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify({
        name: 'Blue Shirt',
        sku: 'SHIRT-001',
        barcode: '2001234567893',
        category_id: category.id,
        unit: 'pcs',
        cost_price: '12.34',
        selling_price: '19.99',
        reorder_level: 2,
        is_active: true,
      }),
    });
    assert.equal(updateProduct.status, 200);
    assert.equal((await updateProduct.json()).data.stock_quantity, 3);

    const listing = await fetch(`${baseUrl}/api/products?search=Blue&page=1&limit=10`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    const productPage = await listing.json();
    assert.equal(productPage.data.length, 1);
    assert.equal(productPage.pagination.total, 1);

    const checkout = await fetch(`${baseUrl}/api/sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify({
        items: [{ product_id: product.id, quantity: 1 }, { product_id: product.id, quantity: 1 }],
        discount_type: 'percent',
        discount_value: 7.25,
        tax_rate: 5,
        payment_method: 'cash',
        amount_paid: 50,
        customer_name: 'Customer',
      }),
    });
    assert.equal(checkout.status, 201);
    const sale = (await checkout.json()).data;
    assert.equal(sale.subtotal, 39.98);
    assert.equal(sale.discount_amount, 2.9);
    assert.equal(sale.tax_amount, 1.85);
    assert.equal(sale.total, 38.93);
    assert.equal(sale.change_due, 11.07);
    assert.equal(sale.items.length, 1);
    assert.equal(sale.items[0].quantity, 2);
    assert.equal('unit_cost' in sale.items[0], false);
    assert.equal(db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(product.id).stock_quantity, 1);

    const saleList = await fetch(`${baseUrl}/api/sales?status=completed`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    const salesPage = await saleList.json();
    assert.equal(salesPage.pagination.total, 1);
    assert.equal(salesPage.summary.revenue, 38.93);

    const failedCheckout = await fetch(`${baseUrl}/api/sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify({
        items: [{ product_id: product.id, quantity: 2 }],
        payment_method: 'cash',
      }),
    });
    assert.equal(failedCheckout.status, 409);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM sales').get().count, 1);
    assert.equal(db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(product.id).stock_quantity, 1);

    const movementAdjustment = await fetch(`${baseUrl}/api/stock/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify({
        type: 'purchase',
        update_cost: false,
        items: [{ product_id: product.id, quantity: 2, unit_cost: 20 }],
      }),
    });
    assert.equal(movementAdjustment.status, 201);
    assert.equal(db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(product.id).stock_quantity, 3);
    assert.equal(db.prepare('SELECT cost_price_cents FROM products WHERE id = ?').get(product.id).cost_price_cents, 1234);

    const voidResponse = await fetch(`${baseUrl}/api/sales/${sale.id}/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify({ reason: 'Test void' }),
    });
    assert.equal(voidResponse.status, 200);
    assert.equal((await voidResponse.json()).data.status, 'void');
    assert.equal(db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(product.id).stock_quantity, 5);

    const movementHistory = await fetch(`${baseUrl}/api/stock/movements?product_id=${product.id}`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    const movementData = await movementHistory.json();
    assert.equal(movementHistory.status, 200);
    assert.equal(movementData.pagination.total, 4);

    const deleteProduct = await fetch(`${baseUrl}/api/products/${product.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    assert.equal((await deleteProduct.json()).message, 'Product has history, so it was deactivated instead of deleted');
    assert.equal(db.prepare('SELECT is_active FROM products WHERE id = ?').get(product.id).is_active, 0);

    const deleteCategory = await fetch(`${baseUrl}/api/categories/${category.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    assert.equal(deleteCategory.status, 204);
    assert.equal(db.prepare('SELECT category_id FROM products WHERE id = ?').get(product.id).category_id, null);

    const cashierHash = bcrypt.hashSync('cashier-password-123', 4);
    db.prepare(
      `INSERT INTO users (name, username, password_hash, role)
       VALUES ('Cashier', 'cashier', ?, 'cashier')`
    ).run(cashierHash);
    const cashierLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'cashier', password: 'cashier-password-123' }),
    });
    const cashierToken = (await cashierLogin.json()).token;
    const cashierProduct = await fetch(`${baseUrl}/api/products/${product.id}`, {
      headers: { Authorization: `Bearer ${cashierToken}` },
    });
    const cashierProductBody = (await cashierProduct.json()).data;
    assert.equal('cost_price' in cashierProductBody, false);
    assert.equal((await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cashierToken}` },
      body: JSON.stringify({ name: 'Blocked', sku: 'BLOCKED', cost_price: '1.00', selling_price: '2.00' }),
    })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/sales/${sale.id}`, {
      headers: { Authorization: `Bearer ${cashierToken}` },
    })).status, 403);

    const changePassword = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.token}`,
      },
      body: JSON.stringify({
        currentPassword: 'local-secret-123',
        newPassword: 'replacement-456',
      }),
    });
    assert.equal(changePassword.status, 200);
    assert.equal((await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    })).status, 401);
  });
});

test('loopback API rejects untrusted origins and host headers', async () => {
  await withDesktopApp(async ({ baseUrl }) => {
    const invalidOrigin = await fetch(`${baseUrl}/api/setup/status`, {
      headers: { Origin: 'https://untrusted.invalid' },
    });
    assert.equal(invalidOrigin.status, 403);

    const url = new URL(`${baseUrl}/api/setup/status`);
    const invalidHost = await new Promise((resolve, reject) => {
      const request = http.get({
        hostname: url.hostname,
        port: Number(url.port),
        path: url.pathname,
        headers: { host: `localhost:${url.port}` },
      }, (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      });
      request.on('error', reject);
    });
    assert.equal(invalidHost, 403);

    const malformedJson = await fetch(`${baseUrl}/api/setup/initialize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    });
    assert.equal(malformedJson.status, 400);
  });
});
