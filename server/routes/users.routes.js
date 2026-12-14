'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { body, param } = require('express-validator');
const { pool } = require('../config/db');
const config = require('../config/env');
const validate = require('../middleware/validate');
const { authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');

const router = express.Router();
router.use(authorize('admin'));

const ROLES = ['admin', 'cashier', 'stock_manager'];
const SAFE_COLS = 'id, name, username, email, role, is_active, last_login_at, created_at';

const passwordRule = (field, optional = false) => {
  let chain = body(field);
  if (optional) chain = chain.optional({ values: 'falsy' });
  return chain
    .isString()
    .isLength({ min: 8, max: 100 }).withMessage('Password must be 8-100 characters')
    .matches(/[A-Za-z]/).withMessage('Password must contain a letter')
    .matches(/\d/).withMessage('Password must contain a number');
};

/** GET /api/users */
router.get('/', async (_req, res) => {
  const [rows] = await pool.query(`SELECT ${SAFE_COLS} FROM users ORDER BY name`);
  res.json({ data: rows });
});

/** POST /api/users */
router.post(
  '/',
  [
    body('name').trim().notEmpty().withMessage('Name is required').isLength({ max: 100 }),
    body('username').trim().matches(/^[a-zA-Z0-9_.-]{3,50}$/).withMessage('Username: 3-50 letters, numbers, _ . -'),
    body('email').optional({ values: 'falsy' }).trim().isEmail().withMessage('Invalid email').normalizeEmail(),
    body('role').isIn(ROLES).withMessage('Invalid role'),
    passwordRule('password'),
  ],
  validate,
  async (req, res) => {
    const { name, username, email, role, password } = req.body;
    const hash = await bcrypt.hash(password, config.bcryptRounds);
    const [r] = await pool.query(
      'INSERT INTO users (name, username, email, role, password_hash) VALUES (?, ?, ?, ?, ?)',
      [name, username, email || null, role, hash]
    );
    const [[user]] = await pool.query(`SELECT ${SAFE_COLS} FROM users WHERE id = ?`, [r.insertId]);
    res.status(201).json({ data: user });
  }
);

/** PUT /api/users/:id */
router.put(
  '/:id',
  [
    param('id').isInt({ min: 1 }).toInt(),
    body('name').trim().notEmpty().isLength({ max: 100 }),
    body('email').optional({ values: 'falsy' }).trim().isEmail().withMessage('Invalid email').normalizeEmail(),
    body('role').isIn(ROLES).withMessage('Invalid role'),
    body('is_active').isBoolean().toBoolean(),
    passwordRule('password', true),
  ],
  validate,
  async (req, res) => {
    const id = req.params.id;
    const { name, email, role, is_active, password } = req.body;
    if (id === req.user.id && (role !== 'admin' || !is_active)) {
      throw AppError.badRequest('You cannot demote or disable your own account');
    }
    const [[existing]] = await pool.query('SELECT id, role, is_active FROM users WHERE id = ?', [id]);
    if (!existing) throw AppError.notFound('User not found');

    const sets = ['name = ?', 'email = ?', 'role = ?', 'is_active = ?'];
    const vals = [name, email || null, role, is_active ? 1 : 0];
    if (password) {
      sets.push('password_hash = ?');
      vals.push(await bcrypt.hash(password, config.bcryptRounds));
    }
    // Security-relevant change -> invalidate that user's existing sessions
    if (password || existing.role !== role || Boolean(existing.is_active) !== is_active) {
      sets.push('token_version = token_version + 1');
    }
    vals.push(id);
    await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, vals);
    const [[user]] = await pool.query(`SELECT ${SAFE_COLS} FROM users WHERE id = ?`, [id]);
    res.json({ data: user });
  }
);

module.exports = router;
