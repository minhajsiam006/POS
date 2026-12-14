'use strict';
/**
 * npm run db:init
 * Creates the database (if allowed), applies database/schema.sql and creates
 * the first admin from ADMIN_* env vars (skipped if the username exists).
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const config = require('../config/env');

(async () => {
  const base = { host: config.db.host, port: config.db.port, user: config.db.user, password: config.db.password, multipleStatements: true };
  let conn = await mysql.createConnection(base);
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${config.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } catch (e) {
    console.warn(`Could not create database (${e.code}); assuming it already exists.`);
  }
  await conn.end();

  conn = await mysql.createConnection({ ...base, database: config.db.database });
  const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
  await conn.query(sql);
  console.log('Schema applied.');

  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD;
  const [rows] = await conn.query('SELECT id FROM users WHERE username = ?', [username]);
  if (rows.length) {
    console.log(`Admin "${username}" already exists - skipped.`);
  } else if (!password) {
    console.log('ADMIN_PASSWORD not set - no admin created. Run `npm run create-admin` later.');
  } else {
    const hash = await bcrypt.hash(password, config.bcryptRounds);
    await conn.query("INSERT INTO users (name, username, password_hash, role) VALUES (?, ?, ?, 'admin')", [
      process.env.ADMIN_NAME || 'Administrator', username, hash,
    ]);
    console.log(`Admin "${username}" created. CHANGE THE PASSWORD after first login and remove ADMIN_PASSWORD from .env.`);
  }
  await conn.end();
})().catch((e) => {
  console.error('DB init failed:', e.message);
  process.exit(1);
});
