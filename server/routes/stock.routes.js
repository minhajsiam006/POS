'use strict';
const express = require('express');
const { body, query } = require('express-validator');
const { pool, withTransaction } = require('../config/db');
const validate = require('../middleware/validate');
const { authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');
const { paginate } = require('../utils/helpers');

const router = express.Router();
router.use(authorize('admin', 'stock_manager'));

/**
 * POST /api/stock/adjust
 * {
 *   type: 'purchase' | 'return' | 'adjustment' | 'damage',
 *   note?: string,
 *   update_cost?: boolean,          // purchase only: set product cost_price = unit_cost
 *   items: [{ product_id, quantity, unit_cost? }]
 * }
 * purchase/return: quantity > 0 adds stock
 * damage:          quantity > 0 removes stock
 * adjustment:      signed quantity (+/-), e.g. after a physical count
 *
 * All items are applied atomically: rows are locked (SELECT ... FOR UPDATE)
 * in id order to avoid deadlocks, and the whole batch rolls back if any
 * item would make stock negative.
 */
router.post(
  '/adjust',
  [
    body('type').isIn(['purchase', 'return', 'adjustment', 'damage']).withMessage('Invalid movement type'),
    body('note').optional({ values: 'falsy' }).trim().isLength({ max: 255 }),
    body('update_cost').optional().isBoolean().toBoolean(),
    body('items').isArray({ min: 1, max: 500 }).withMessage('At least one item is required'),
    body('items.*.product_id').isInt({ min: 1 }).withMessage('Invalid product').toInt(),
    body('items.*.quantity').isInt({ min: -1000000, max: 1000000 }).withMessage('Quantity must be a whole number').toInt(),
    body('items.*.unit_cost').optional({ values: 'null' }).isFloat({ min: 0 }).toFloat(),
  ],
  validate,
  async (req, res) => {
    const { type, note, update_cost, items } = req.body;

    // merge duplicate product lines
    const merged = new Map();
    for (const it of items) {
      if (it.quantity === 0) continue;
      if (type !== 'adjustment' && it.quantity < 0) throw AppError.badRequest('Quantity must be positive for this movement type');
      const prev = merged.get(it.product_id);
      merged.set(it.product_id, {
        product_id: it.product_id,
        quantity: (prev?.quantity || 0) + it.quantity,
        unit_cost: it.unit_cost ?? prev?.unit_cost ?? null,
      });
    }
    if (!merged.size) throw AppError.badRequest('Nothing to adjust');
    const list = [...merged.values()].sort((a, b) => a.product_id - b.product_id);
    const ids = list.map((i) => i.product_id);

    const results = await withTransaction(async (conn) => {
      const [rows] = await conn.query(
        'SELECT id, name, stock_quantity FROM products WHERE id IN (?) ORDER BY id FOR UPDATE',
        [ids]
      );
      const byId = new Map(rows.map((r) => [r.id, r]));
      const out = [];
      for (const it of list) {
        const p = byId.get(it.product_id);
        if (!p) throw AppError.badRequest(`Product #${it.product_id} not found`);
        const delta = type === 'damage' ? -Math.abs(it.quantity) : it.quantity;
        const after = p.stock_quantity + delta;
        if (after < 0) throw AppError.badRequest(`"${p.name}" would go negative (in stock: ${p.stock_quantity})`);

        await conn.query('UPDATE products SET stock_quantity = ? WHERE id = ?', [after, p.id]);
        if (type === 'purchase' && update_cost && it.unit_cost != null) {
          await conn.query('UPDATE products SET cost_price = ? WHERE id = ?', [it.unit_cost, p.id]);
        }
        await conn.query(
          `INSERT INTO stock_movements (product_id, user_id, type, quantity, stock_before, stock_after, unit_cost, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [p.id, req.user.id, type, delta, p.stock_quantity, after, it.unit_cost, note || null]
        );
        out.push({ product_id: p.id, name: p.name, stock_before: p.stock_quantity, stock_after: after });
      }
      return out;
    });

    res.status(201).json({ message: `${results.length} product(s) updated`, data: results });
  }
);

/** GET /api/stock/movements?product_id=&type=&from=YYYY-MM-DD&to=YYYY-MM-DD&page=&limit= */
router.get(
  '/movements',
  [
    query('product_id').optional({ values: 'falsy' }).isInt({ min: 1 }).toInt(),
    query('type').optional({ values: 'falsy' }).isIn(['initial', 'purchase', 'sale', 'adjustment', 'damage', 'return', 'void']),
    query('from').optional({ values: 'falsy' }).isDate(),
    query('to').optional({ values: 'falsy' }).isDate(),
  ],
  validate,
  async (req, res) => {
    const { page, limit, offset } = paginate(req.query, 50);
    const where = [];
    const vals = [];
    if (req.query.product_id) { where.push('m.product_id = ?'); vals.push(req.query.product_id); }
    if (req.query.type) { where.push('m.type = ?'); vals.push(req.query.type); }
    if (req.query.from) { where.push('m.created_at >= ?'); vals.push(`${req.query.from} 00:00:00`); }
    if (req.query.to) { where.push('m.created_at <= ?'); vals.push(`${req.query.to} 23:59:59`); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM stock_movements m ${w}`, vals);
    const [rows] = await pool.query(
      `SELECT m.*, p.name AS product_name, p.sku, u.name AS user_name, s.invoice_no
         FROM stock_movements m
         JOIN products p ON p.id = m.product_id
         LEFT JOIN users u ON u.id = m.user_id
         LEFT JOIN sales s ON s.id = m.sale_id
        ${w} ORDER BY m.id DESC LIMIT ? OFFSET ?`,
      [...vals, limit, offset]
    );
    res.json({ data: rows, pagination: { page, limit, total } });
  }
);

module.exports = router;
