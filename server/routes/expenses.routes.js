'use strict';
const express = require('express');
const { body, param, query } = require('express-validator');
const { pool } = require('../config/db');
const validate = require('../middleware/validate');
const { authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');
const { paginate, likeEscape } = require('../utils/helpers');

const router = express.Router();
router.use(authorize('admin'));

const METHODS = ['cash', 'card', 'bank', 'mobile', 'other'];

// ---------- expense categories ----------
router.get('/categories', async (_req, res) => {
  const [rows] = await pool.query('SELECT id, name FROM expense_categories ORDER BY name');
  res.json({ data: rows });
});

router.post('/categories', [body('name').trim().notEmpty().withMessage('Name is required').isLength({ max: 100 })], validate, async (req, res) => {
  const [r] = await pool.query('INSERT INTO expense_categories (name) VALUES (?)', [req.body.name]);
  res.status(201).json({ data: { id: r.insertId, name: req.body.name } });
});

router.delete('/categories/:id', [param('id').isInt({ min: 1 }).toInt()], validate, async (req, res) => {
  const [r] = await pool.query('DELETE FROM expense_categories WHERE id = ?', [req.params.id]);
  if (!r.affectedRows) throw AppError.notFound('Category not found');
  res.status(204).end();
});

// ---------- expenses ----------
/** GET /api/expenses?from=&to=&category_id=&search=&page=&limit= */
router.get(
  '/',
  [
    query('from').optional({ values: 'falsy' }).isDate(),
    query('to').optional({ values: 'falsy' }).isDate(),
    query('category_id').optional({ values: 'falsy' }).isInt({ min: 1 }).toInt(),
    query('search').optional().trim().isLength({ max: 100 }),
  ],
  validate,
  async (req, res) => {
    const { page, limit, offset } = paginate(req.query);
    const where = [];
    const vals = [];
    if (req.query.from) { where.push('e.expense_date >= ?'); vals.push(req.query.from); }
    if (req.query.to) { where.push('e.expense_date <= ?'); vals.push(req.query.to); }
    if (req.query.category_id) { where.push('e.category_id = ?'); vals.push(req.query.category_id); }
    if (req.query.search) {
      const s = `%${likeEscape(req.query.search)}%`;
      where.push('(e.title LIKE ? OR e.reference LIKE ? OR e.note LIKE ?)');
      vals.push(s, s, s);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [[agg]] = await pool.query(`SELECT COUNT(*) AS total, COALESCE(SUM(amount),0) AS amount FROM expenses e ${w}`, vals);
    const [rows] = await pool.query(
      `SELECT e.*, c.name AS category_name, u.name AS user_name
         FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id LEFT JOIN users u ON u.id = e.user_id
        ${w} ORDER BY e.expense_date DESC, e.id DESC LIMIT ? OFFSET ?`,
      [...vals, limit, offset]
    );
    res.json({ data: rows, summary: { amount: agg.amount }, pagination: { page, limit, total: agg.total } });
  }
);

const rules = [
  body('title').trim().notEmpty().withMessage('Title is required').isLength({ max: 150 }),
  body('amount').isFloat({ gt: 0, max: 9999999999 }).withMessage('Amount must be greater than 0').toFloat(),
  body('expense_date').isDate().withMessage('Valid date is required (YYYY-MM-DD)'),
  body('category_id').optional({ values: 'falsy' }).isInt({ min: 1 }).toInt(),
  body('payment_method').optional().isIn(METHODS),
  body('reference').optional({ values: 'falsy' }).trim().isLength({ max: 100 }),
  body('note').optional({ values: 'falsy' }).trim().isLength({ max: 255 }),
];

router.post('/', rules, validate, async (req, res) => {
  const b = req.body;
  const [r] = await pool.query(
    `INSERT INTO expenses (category_id, user_id, title, amount, expense_date, payment_method, reference, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [b.category_id || null, req.user.id, b.title, b.amount, b.expense_date, b.payment_method || 'cash', b.reference || null, b.note || null]
  );
  const [[row]] = await pool.query('SELECT * FROM expenses WHERE id = ?', [r.insertId]);
  res.status(201).json({ data: row });
});

router.put('/:id', [param('id').isInt({ min: 1 }).toInt(), ...rules], validate, async (req, res) => {
  const b = req.body;
  const [r] = await pool.query(
    `UPDATE expenses SET category_id = ?, title = ?, amount = ?, expense_date = ?, payment_method = ?, reference = ?, note = ?
      WHERE id = ?`,
    [b.category_id || null, b.title, b.amount, b.expense_date, b.payment_method || 'cash', b.reference || null, b.note || null, req.params.id]
  );
  if (!r.affectedRows) throw AppError.notFound('Expense not found');
  const [[row]] = await pool.query('SELECT * FROM expenses WHERE id = ?', [req.params.id]);
  res.json({ data: row });
});

router.delete('/:id', [param('id').isInt({ min: 1 }).toInt()], validate, async (req, res) => {
  const [r] = await pool.query('DELETE FROM expenses WHERE id = ?', [req.params.id]);
  if (!r.affectedRows) throw AppError.notFound('Expense not found');
  res.status(204).end();
});

module.exports = router;
