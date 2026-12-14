'use strict';
const express = require('express');
const { body, param } = require('express-validator');
const { pool } = require('../config/db');
const validate = require('../middleware/validate');
const { authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');

const router = express.Router();

/** GET /api/categories  (any logged-in user) */
router.get('/', async (_req, res) => {
  const [rows] = await pool.query(
    `SELECT c.id, c.name, c.description, COUNT(p.id) AS product_count
       FROM categories c LEFT JOIN products p ON p.category_id = c.id
      GROUP BY c.id ORDER BY c.name`
  );
  res.json({ data: rows });
});

const rules = [
  body('name').trim().notEmpty().withMessage('Category name is required').isLength({ max: 100 }),
  body('description').optional({ values: 'null' }).trim().isLength({ max: 255 }),
];

router.post('/', authorize('admin', 'stock_manager'), rules, validate, async (req, res) => {
  const [r] = await pool.query('INSERT INTO categories (name, description) VALUES (?, ?)', [
    req.body.name, req.body.description || null,
  ]);
  res.status(201).json({ data: { id: r.insertId, name: req.body.name, description: req.body.description || null } });
});

router.put('/:id', authorize('admin', 'stock_manager'), [param('id').isInt({ min: 1 }).toInt(), ...rules], validate, async (req, res) => {
  const [r] = await pool.query('UPDATE categories SET name = ?, description = ? WHERE id = ?', [
    req.body.name, req.body.description || null, req.params.id,
  ]);
  if (!r.affectedRows) throw AppError.notFound('Category not found');
  res.json({ data: { id: req.params.id, name: req.body.name, description: req.body.description || null } });
});

router.delete('/:id', authorize('admin'), [param('id').isInt({ min: 1 }).toInt()], validate, async (req, res) => {
  // products.category_id is ON DELETE SET NULL, so products are kept
  const [r] = await pool.query('DELETE FROM categories WHERE id = ?', [req.params.id]);
  if (!r.affectedRows) throw AppError.notFound('Category not found');
  res.status(204).end();
});

module.exports = router;
