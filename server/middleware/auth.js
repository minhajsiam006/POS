'use strict';
const jwt = require('jsonwebtoken');
const config = require('../config/env');
const { pool } = require('../config/db');
const AppError = require('../utils/AppError');

function signToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, tv: user.token_version },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn, algorithm: 'HS256' }
  );
}

/**
 * Verifies the Bearer JWT, then re-loads the user so that deactivated users,
 * role changes and password changes (token_version bump) take effect
 * immediately instead of waiting for the token to expire.
 */
async function authenticate(req, _res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return next(AppError.unauthorized());

  let payload;
  try {
    payload = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'] });
  } catch (e) {
    return next(AppError.unauthorized(e.name === 'TokenExpiredError' ? 'Session expired, please log in again' : 'Invalid token'));
  }

  const [rows] = await pool.query(
    'SELECT id, name, username, email, role, is_active, token_version FROM users WHERE id = ?',
    [payload.sub]
  );
  const user = rows[0];
  if (!user || !user.is_active || user.token_version !== payload.tv) {
    return next(AppError.unauthorized('Session is no longer valid'));
  }
  req.user = user;
  next();
}

/** Role guard: authorize('admin', 'stock_manager') */
const authorize = (...roles) => (req, _res, next) => {
  if (!req.user) return next(AppError.unauthorized());
  if (!roles.includes(req.user.role)) return next(AppError.forbidden());
  next();
};

module.exports = { signToken, authenticate, authorize };
