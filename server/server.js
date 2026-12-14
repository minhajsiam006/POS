'use strict';
const app = require('./app');
const config = require('./config/env');
const { pool } = require('./config/db');

const server = app.listen(config.port, () => {
  console.log(`POS server running on port ${config.port} (${config.env})`);
});

pool.query('SELECT 1')
  .then(() => console.log('MySQL connected'))
  .catch((e) => console.error('MySQL connection failed:', e.code || e.message));

function shutdown(signal) {
  console.log(`${signal} received, shutting down...`);
  server.close(async () => {
    try { await pool.end(); } catch (_) { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
