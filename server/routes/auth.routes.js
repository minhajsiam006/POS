'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { body } = require('express-validator');
const { pool } = require('../config/db');
const config = require('../config/env');
const validate = require('../middleware/validate');
const { signToken, authenticate } = require('../middleware/auth');
const AppError = require('../utils/AppError');

const router = express.Router();

// Brute-force protection on login: 10 attempts / 15 min per IP
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: { message: 'Too many login attempts. Try again in 15 minutes.' } },
});

// A dummy hash so response time is similar whether or not the user exists
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);

/** POST /api/auth/login  { username, password } -> { token, user } */
router.post(
  '/login',
  loginLimiter,
  [
    body('username').trim().notEmpty().withMessage('Username is required').isLength({ max: 50 }),
    body('password').isString().notEmpty().withMessage('Password is required').isLength({ max: 200 }),
  ],
  validate,
  async (req, res) => {
    const { username, password } = req.body;
    const [rows] = await pool.query(
      'SELECT id, name, username, email, role, is_active, password_hash, token_version FROM users WHERE username = ?',
      [username]
    );
    const user = rows[0];
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) throw AppError.unauthorized('Invalid username or password');
    if (!user.is_active) throw AppError.forbidden('This account is disabled');

    await pool.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [user.id]);
    const token = signToken(user);
    delete user.password_hash;
    delete user.token_version;
    res.json({ token, user });
  }
);

/** GET /api/auth/me */
router.get('/me', authenticate, (req, res) => {
  const { token_version, ...user } = req.user; // eslint-disable-line no-unused-vars
  res.json({ user });
});

/** POST /api/auth/change-password { currentPassword, newPassword } */
router.post(
  '/change-password',
  authenticate,
  [
    body('currentPassword').isString().notEmpty().withMessage('Current password is required'),
    body('newPassword')
      .isString()
      .isLength({ min: 8, max: 100 }).withMessage('New password must be 8-100 characters')
      .matches(/[A-Za-z]/).withMessage('New password must contain a letter')
      .matches(/\d/).withMessage('New password must contain a number'),
  ],
  validate,
  async (req, res) => {
    const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    const ok = await bcrypt.compare(req.body.currentPassword, rows[0].password_hash);
    if (!ok) throw AppError.badRequest('Current password is incorrect');
    const hash = await bcrypt.hash(req.body.newPassword, config.bcryptRounds);
    // bump token_version -> logs out all other sessions
    await pool.query('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', [hash, req.user.id]);
    const [[u]] = await pool.query('SELECT id, role, token_version FROM users WHERE id = ?', [req.user.id]);
    res.json({ message: 'Password changed', token: signToken(u) });
  }
);

module.exports = router;
