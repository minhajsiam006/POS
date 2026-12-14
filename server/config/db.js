'use strict';
const mysql = require('mysql2/promise');
const config = require('./env');

const pool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  connectionLimit: config.db.connectionLimit,
  waitForConnections: true,
  queueLimit: 0,
  charset: 'utf8mb4',
  timezone: config.db.timezone,
  dateStrings: true, // return DATE/DATETIME as strings (no JS timezone surprises)
  decimalNumbers: true, // DECIMAL -> JS number (values are 2dp money, safe range)
  enableKeepAlive: true,
});

// Make NOW()/CURRENT_TIMESTAMP use the shop's timezone on every connection
pool.on('connection', (conn) => {
  conn.query('SET time_zone = ?', [config.db.timezone]);
});

/**
 * Run `fn(conn)` inside a DB transaction. Commits on success, rolls back on
 * any thrown error and always releases the connection.
 */
async function withTransaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { pool, withTransaction };
