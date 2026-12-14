'use strict';
/**
 * npm run create-admin -- <username> <password> ["Full Name"]
 * Creates an admin, or resets the password (and re-activates) if the user exists.
 */
const bcrypt = require('bcryptjs');
const config = require('../config/env');
const { pool } = require('../config/db');

(async () => {
  const [username, password, name = 'Administrator'] = process.argv.slice(2);
  if (!username || !password) {
    console.error('Usage: npm run create-admin -- <username> <password> ["Full Name"]');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('Password must be at least 8 characters');
    process.exit(1);
  }
  const hash = await bcrypt.hash(password, config.bcryptRounds);
  const [rows] = await pool.query('SELECT id FROM users WHERE username = ?', [username]);
  if (rows.length) {
    await pool.query(
      "UPDATE users SET password_hash = ?, role = 'admin', is_active = 1, token_version = token_version + 1 WHERE id = ?",
      [hash, rows[0].id]
    );
    console.log(`User "${username}" updated: admin role, password reset.`);
  } else {
    await pool.query("INSERT INTO users (name, username, password_hash, role) VALUES (?, ?, ?, 'admin')", [name, username, hash]);
    console.log(`Admin "${username}" created.`);
  }
  await pool.end();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
