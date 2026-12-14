'use strict';
const config = require('../config/env');

function notFound(req, res) {
  res.status(404).json({ error: { message: `Route not found: ${req.method} ${req.originalUrl}` } });
}

// Map common MySQL errors to friendly HTTP responses
function mapDbError(err) {
  switch (err.code) {
    case 'ER_DUP_ENTRY': {
      const m = /for key '(?:[\w]+\.)?([\w]+)'/.exec(err.sqlMessage || '');
      const key = m ? m[1] : '';
      const field = key.replace(/^uq_[a-z_]+?_/, '') || 'value';
      return { status: 409, message: `A record with this ${field} already exists` };
    }
    case 'ER_NO_REFERENCED_ROW_2':
      return { status: 400, message: 'Referenced record does not exist' };
    case 'ER_ROW_IS_REFERENCED_2':
      return { status: 409, message: 'This record is in use and cannot be deleted' };
    case 'ER_CHECK_CONSTRAINT_VIOLATED':
      return { status: 400, message: 'Value violates a data rule (e.g. negative stock or price)' };
    case 'ER_LOCK_DEADLOCK':
    case 'ER_LOCK_WAIT_TIMEOUT':
      return { status: 503, message: 'The system is busy, please retry' };
    case 'ECONNREFUSED':
    case 'PROTOCOL_CONNECTION_LOST':
      return { status: 503, message: 'Database unavailable' };
    default:
      return null;
  }
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  // Malformed JSON body
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { message: 'Malformed JSON body' } });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: { message: 'Request body too large' } });
  }

  const db = mapDbError(err);
  const status = err.expose ? err.status : db ? db.status : 500;
  const message = err.expose ? err.message : db ? db.message : 'Internal server error';

  if (status >= 500) {
    console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`, err);
  }

  const body = { error: { message } };
  if (err.details) body.error.details = err.details;
  if (!config.isProd && status >= 500) body.error.stack = err.stack;
  res.status(status).json(body);
}

module.exports = { notFound, errorHandler };
