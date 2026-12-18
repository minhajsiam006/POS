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

async function withDesktopApp(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-desktop-api-'));
  const db = openSqliteDatabase(path.join(directory, 'pos.sqlite'));
  const app = createDesktopApp({ db, jwtSecret: crypto.randomBytes(48).toString('hex') });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  app.locals.httpServer = server;
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    await run({ app, baseUrl });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('first-run setup creates one admin and supports offline login and settings', async () => {
  await withDesktopApp(async ({ baseUrl }) => {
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
