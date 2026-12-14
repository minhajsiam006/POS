'use strict';
const express = require('express');
const { body, param, query } = require('express-validator');
const { pool, withTransaction } = require('../config/db');
const validate = require('../middleware/validate');
const { authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');
const { paginate, ean13CheckDigit, likeEscape } = require('../utils/helpers');

const router = express.Router();
const canManage = authorize('admin', 'stock_manager');

const SELECT = `
  SELECT p.id, p.category_id, c.name AS category_name, p.name, p.sku, p.barcode, p.unit,
         p.cost_price, p.selling_price, p.stock_quantity, p.reorder_level, p.is_active,
         p.created_at, p.updated_at
    FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

/** Hide cost price from cashiers */
function shape(req, p) {
  if (req.user.role === 'cashier') {
    const { cost_price, ...rest } = p; // eslint-disable-line no-unused-vars
    return rest;
  }
  return p;
}

/**
 * GET /api/products?search=&category_id=&low_stock=1&status=active|inactive|all&page=&limit=
 */
router.get(
  '/',
  [
    query('search').optional().trim().isLength({ max: 100 }),
    query('category_id').optional({ values: 'falsy' }).isInt({ min: 1 }).toInt(),
    query('status').optional().isIn(['active', 'inactive', 'all']),
  ],
  validate,
  async (req, res) => {
    const { page, limit, offset } = paginate(req.query);
    const where = [];
    const vals = [];
    const status = req.query.status || 'active';
    if (status === 'active') where.push('p.is_active = 1');
    if (status === 'inactive') where.push('p.is_active = 0');
    if (req.query.search) {
      const s = `%${likeEscape(req.query.search)}%`;
      where.push('(p.name LIKE ? OR p.sku LIKE ? OR p.barcode LIKE ?)');
      vals.push(s, s, s);
    }
    if (req.query.category_id) { where.push('p.category_id = ?'); vals.push(req.query.category_id); }
    if (req.query.low_stock === '1') where.push('p.stock_quantity <= p.reorder_level');
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM products p ${w}`, vals);
    const [rows] = await pool.query(`${SELECT} ${w} ORDER BY p.name LIMIT ? OFFSET ?`, [...vals, limit, offset]);
    res.json({ data: rows.map((p) => shape(req, p)), pagination: { page, limit, total } });
  }
);

/**
 * GET /api/products/lookup/:code  - exact barcode or SKU match.
 * Used by the barcode scanner (POS + stock receiving).
 */
router.get('/lookup/:code', [param('code').trim().notEmpty().isLength({ max: 64 })], validate, async (req, res) => {
  const code = req.params.code;
  const [rows] = await pool.query(`${SELECT} WHERE p.barcode = ? OR p.sku = ? ORDER BY (p.barcode = ?) DESC LIMIT 1`, [code, code, code]);
  if (!rows[0]) throw AppError.notFound(`No product found for code "${code}"`);
  res.json({ data: shape(req, rows[0]) });
});

/** POST /api/products/generate-barcode -> unique in-store EAN-13 (prefix 200-299 is reserved for internal use) */
router.post('/generate-barcode', canManage, async (_req, res) => {
  for (let attempt = 0; attempt < 20; attempt++) {
    let d12 = '20' + String(Math.floor(Math.random() * 10));
    while (d12.length < 12) d12 += String(Math.floor(Math.random() * 10));
    const code = d12 + ean13CheckDigit(d12);
    const [rows] = await pool.query('SELECT id FROM products WHERE barcode = ?', [code]);
    if (!rows.length) return res.json({ data: { barcode: code } });
  }
  throw new AppError(500, 'Could not generate a unique barcode, try again');
});

router.get('/:id', [param('id').isInt({ min: 1 }).toInt()], validate, async (req, res) => {
  const [rows] = await pool.query(`${SELECT} WHERE p.id = ?`, [req.params.id]);
  if (!rows[0]) throw AppError.notFound('Product not found');
  res.json({ data: shape(req, rows[0]) });
});

const productRules = [
  body('name').trim().notEmpty().withMessage('Product name is required').isLength({ max: 150 }),
  body('sku').trim().notEmpty().withMessage('SKU is required').matches(/^[A-Za-z0-9._\-/]{1,64}$/).withMessage('SKU: up to 64 letters, numbers, . _ - /'),
  body('barcode').optional({ values: 'falsy' }).trim().matches(/^[A-Za-z0-9\-. $/+%]{1,64}$/).withMessage('Barcode contains invalid characters'),
  body('category_id').optional({ values: 'falsy' }).isInt({ min: 1 }).toInt(),
  body('unit').optional({ values: 'falsy' }).trim().isLength({ max: 20 }),
  body('cost_price').isFloat({ min: 0, max: 9999999999 }).withMessage('Cost price must be >= 0').toFloat(),
  body('selling_price').isFloat({ min: 0, max: 9999999999 }).withMessage('Selling price must be >= 0').toFloat(),
  body('reorder_level').optional({ values: 'falsy' }).isInt({ min: 0, max: 1000000 }).toInt(),
  body('is_active').optional().isBoolean().toBoolean(),
];

/** POST /api/products  (initial_stock creates an 'initial' stock movement in the same transaction) */
router.post(
  '/',
  canManage,
  [...productRules, body('initial_stock').optional({ values: 'falsy' }).isInt({ min: 0, max: 10000000 }).withMessage('Initial stock must be a whole number >= 0').toInt()],
  validate,
  async (req, res) => {
    const b = req.body;
    const initial = b.initial_stock || 0;
    const id = await withTransaction(async (conn) => {
      const [r] = await conn.query(
        `INSERT INTO products (category_id, name, sku, barcode, unit, cost_price, selling_price, stock_quantity, reorder_level, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [b.category_id || null, b.name, b.sku, b.barcode || null, b.unit || 'pcs', b.cost_price, b.selling_price,
          initial, b.reorder_level ?? 5, b.is_active === false ? 0 : 1]
      );
      if (initial > 0) {
        await conn.query(
          `INSERT INTO stock_movements (product_id, user_id, type, quantity, stock_before, stock_after, unit_cost, note)
           VALUES (?, ?, 'initial', ?, 0, ?, ?, 'Opening stock')`,
          [r.insertId, req.user.id, initial, initial, b.cost_price]
        );
      }
      return r.insertId;
    });
    const [rows] = await pool.query(`${SELECT} WHERE p.id = ?`, [id]);
    res.status(201).json({ data: rows[0] });
  }
);

/** PUT /api/products/:id  (stock is NOT editable here - use /api/stock endpoints so every change is audited) */
router.put('/:id', canManage, [param('id').isInt({ min: 1 }).toInt(), ...productRules], validate, async (req, res) => {
  const b = req.body;
  const [r] = await pool.query(
    `UPDATE products SET category_id = ?, name = ?, sku = ?, barcode = ?, unit = ?, cost_price = ?,
            selling_price = ?, reorder_level = ?, is_active = ? WHERE id = ?`,
    [b.category_id || null, b.name, b.sku, b.barcode || null, b.unit || 'pcs', b.cost_price, b.selling_price,
      b.reorder_level ?? 5, b.is_active === false ? 0 : 1, req.params.id]
  );
  if (!r.affectedRows) throw AppError.notFound('Product not found');
  const [rows] = await pool.query(`${SELECT} WHERE p.id = ?`, [req.params.id]);
  res.json({ data: rows[0] });
});

/** DELETE /api/products/:id - hard delete if never sold/moved, otherwise deactivate (keeps history intact) */
router.delete('/:id', authorize('admin'), [param('id').isInt({ min: 1 }).toInt()], validate, async (req, res) => {
  const id = req.params.id;
  const [[used]] = await pool.query(
    `SELECT (SELECT COUNT(*) FROM sale_items WHERE product_id = ?) +
            (SELECT COUNT(*) FROM stock_movements WHERE product_id = ? AND type <> 'initial') AS n`,
    [id, id]
  );
  if (used.n > 0) {
    const [r] = await pool.query('UPDATE products SET is_active = 0 WHERE id = ?', [id]);
    if (!r.affectedRows) throw AppError.notFound('Product not found');
    return res.json({ message: 'Product has history, so it was deactivated instead of deleted' });
  }
  await withTransaction(async (conn) => {
    await conn.query('DELETE FROM stock_movements WHERE product_id = ?', [id]);
    const [r] = await conn.query('DELETE FROM products WHERE id = ?', [id]);
    if (!r.affectedRows) throw AppError.notFound('Product not found');
  });
  res.json({ message: 'Product deleted' });
});

module.exports = router;
