'use strict';
const express = require('express');
const { body, param, query } = require('express-validator');
const { pool, withTransaction } = require('../config/db');
const validate = require('../middleware/validate');
const { authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');
const { toCents, fromCents, paginate, likeEscape } = require('../utils/helpers');

const router = express.Router();

/**
 * POST /api/sales  - complete a sale (checkout)
 * {
 *   items: [{ product_id, quantity, discount? }],   // discount = money off that line
 *   discount_type: 'none'|'percent'|'fixed', discount_value: number,
 *   tax_rate: number (%),
 *   payment_method: 'cash'|'card'|'mobile'|'other',
 *   amount_paid: number,
 *   customer_name?, customer_phone?, note?
 * }
 *
 * Prices and costs are ALWAYS read from the database (never trusted from the
 * client). Everything happens in a single transaction:
 *   1. lock product rows (FOR UPDATE, ordered by id -> no deadlocks)
 *   2. validate stock for each line
 *   3. insert sale + sale_items
 *   4. decrement stock + write stock_movements ledger rows
 * If any step fails, nothing is written.
 */
router.post(
  '/',
  authorize('admin', 'cashier'),
  [
    body('items').isArray({ min: 1, max: 300 }).withMessage('Cart is empty'),
    body('items.*.product_id').isInt({ min: 1 }).withMessage('Invalid product').toInt(),
    body('items.*.quantity').isInt({ min: 1, max: 100000 }).withMessage('Quantity must be a whole number >= 1').toInt(),
    body('items.*.discount').optional({ values: 'null' }).isFloat({ min: 0 }).withMessage('Line discount must be >= 0').toFloat(),
    body('discount_type').optional().isIn(['none', 'percent', 'fixed']),
    body('discount_value').optional({ values: 'null' }).isFloat({ min: 0 }).toFloat(),
    body('tax_rate').optional({ values: 'null' }).isFloat({ min: 0, max: 100 }).withMessage('Tax rate must be 0-100').toFloat(),
    body('payment_method').isIn(['cash', 'card', 'mobile', 'other']).withMessage('Invalid payment method'),
    body('amount_paid').optional({ values: 'null' }).isFloat({ min: 0 }).toFloat(),
    body('customer_name').optional({ values: 'falsy' }).trim().isLength({ max: 100 }),
    body('customer_phone').optional({ values: 'falsy' }).trim().isLength({ max: 30 }),
    body('note').optional({ values: 'falsy' }).trim().isLength({ max: 255 }),
  ],
  validate,
  async (req, res) => {
    const b = req.body;

    // Merge duplicate lines of the same product
    const lines = new Map();
    for (const it of b.items) {
      const prev = lines.get(it.product_id);
      lines.set(it.product_id, {
        product_id: it.product_id,
        quantity: (prev?.quantity || 0) + it.quantity,
        discountC: (prev?.discountC || 0) + toCents(it.discount || 0),
      });
    }
    const list = [...lines.values()].sort((a, b2) => a.product_id - b2.product_id);

    const saleId = await withTransaction(async (conn) => {
      const [products] = await conn.query(
        'SELECT id, name, sku, selling_price, cost_price, stock_quantity, is_active FROM products WHERE id IN (?) ORDER BY id FOR UPDATE',
        [list.map((l) => l.product_id)]
      );
      const byId = new Map(products.map((p) => [p.id, p]));

      // ---- compute totals in integer cents ----
      let subtotalC = 0;
      let costC = 0;
      const computed = list.map((l) => {
        const p = byId.get(l.product_id);
        if (!p || !p.is_active) throw AppError.badRequest(`Product #${l.product_id} is not available`);
        if (p.stock_quantity < l.quantity) {
          throw AppError.conflict(`Insufficient stock for "${p.name}" (available: ${p.stock_quantity}, requested: ${l.quantity})`);
        }
        const priceC = toCents(p.selling_price);
        const gross = priceC * l.quantity;
        if (l.discountC > gross) throw AppError.badRequest(`Discount on "${p.name}" exceeds line total`);
        const lineC = gross - l.discountC;
        subtotalC += lineC;
        costC += toCents(p.cost_price) * l.quantity;
        return { p, quantity: l.quantity, priceC, discountC: l.discountC, lineC };
      });

      const dType = b.discount_type || 'none';
      const dValue = Number(b.discount_value || 0);
      let discountC = 0;
      if (dType === 'percent') {
        if (dValue > 100) throw AppError.badRequest('Discount percent cannot exceed 100');
        discountC = Math.round((subtotalC * dValue) / 100);
      } else if (dType === 'fixed') {
        discountC = Math.min(toCents(dValue), subtotalC);
      }
      const taxRate = Number(b.tax_rate || 0);
      const taxableC = subtotalC - discountC;
      const taxC = Math.round((taxableC * taxRate) / 100);
      const totalC = taxableC + taxC;

      let paidC = b.amount_paid == null ? totalC : toCents(b.amount_paid);
      if (b.payment_method !== 'cash') paidC = Math.max(paidC, totalC);
      if (paidC < totalC) throw AppError.badRequest(`Amount paid is less than total (${fromCents(totalC).toFixed(2)})`);
      const changeC = paidC - totalC;

      // ---- write sale header ----
      const [r] = await conn.query(
        `INSERT INTO sales (user_id, customer_name, customer_phone, subtotal, discount_type, discount_value, discount_amount,
                            tax_rate, tax_amount, total, total_cost, payment_method, amount_paid, change_due, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [req.user.id, b.customer_name || null, b.customer_phone || null, fromCents(subtotalC), dType,
          dType === 'none' ? 0 : dValue, fromCents(discountC), taxRate, fromCents(taxC), fromCents(totalC),
          fromCents(costC), b.payment_method, fromCents(paidC), fromCents(changeC), b.note || null]
      );
      const id = r.insertId;
      await conn.query(
        `UPDATE sales SET invoice_no = CONCAT('INV-', DATE_FORMAT(created_at, '%y%m%d'), '-', LPAD(id, 6, '0')) WHERE id = ?`,
        [id]
      );

      // ---- items, stock deduction, ledger ----
      const itemRows = computed.map((c) => [id, c.p.id, c.p.name, c.p.sku, c.quantity, fromCents(c.priceC),
        c.p.cost_price, fromCents(c.discountC), fromCents(c.lineC)]);
      await conn.query(
        `INSERT INTO sale_items (sale_id, product_id, product_name, sku, quantity, unit_price, unit_cost, discount, line_total) VALUES ?`,
        [itemRows]
      );
      const moveRows = [];
      for (const c of computed) {
        const after = c.p.stock_quantity - c.quantity;
        await conn.query('UPDATE products SET stock_quantity = ? WHERE id = ?', [after, c.p.id]);
        moveRows.push([c.p.id, req.user.id, 'sale', -c.quantity, c.p.stock_quantity, after, c.p.cost_price, id]);
      }
      await conn.query(
        `INSERT INTO stock_movements (product_id, user_id, type, quantity, stock_before, stock_after, unit_cost, sale_id) VALUES ?`,
        [moveRows]
      );
      return id;
    });

    res.status(201).json({ data: await loadSale(saleId) });
  }
);

async function loadSale(id) {
  const [[sale]] = await pool.query(
    `SELECT s.*, u.name AS cashier_name, v.name AS voided_by_name
       FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN users v ON v.id = s.voided_by
      WHERE s.id = ?`,
    [id]
  );
  if (!sale) return null;
  const [items] = await pool.query(
    'SELECT id, product_id, product_name, sku, quantity, unit_price, discount, line_total FROM sale_items WHERE sale_id = ? ORDER BY id',
    [id]
  );
  sale.items = items;
  return sale;
}

/** GET /api/sales?from=&to=&search=&status=&page=&limit=   (cashiers only see their own sales) */
router.get(
  '/',
  [
    query('from').optional({ values: 'falsy' }).isDate(),
    query('to').optional({ values: 'falsy' }).isDate(),
    query('status').optional({ values: 'falsy' }).isIn(['completed', 'void']),
    query('search').optional().trim().isLength({ max: 100 }),
  ],
  validate,
  async (req, res) => {
    const { page, limit, offset } = paginate(req.query);
    const where = [];
    const vals = [];
    if (req.user.role === 'cashier') { where.push('s.user_id = ?'); vals.push(req.user.id); }
    if (req.query.from) { where.push('s.created_at >= ?'); vals.push(`${req.query.from} 00:00:00`); }
    if (req.query.to) { where.push('s.created_at <= ?'); vals.push(`${req.query.to} 23:59:59`); }
    if (req.query.status) { where.push('s.status = ?'); vals.push(req.query.status); }
    if (req.query.search) {
      const s = `%${likeEscape(req.query.search)}%`;
      where.push('(s.invoice_no LIKE ? OR s.customer_name LIKE ? OR s.customer_phone LIKE ?)');
      vals.push(s, s, s);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [[agg]] = await pool.query(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN s.status='completed' THEN s.total END), 0) AS revenue FROM sales s ${w}`,
      vals
    );
    const [rows] = await pool.query(
      `SELECT s.id, s.invoice_no, s.customer_name, s.total, s.payment_method, s.status, s.created_at,
              u.name AS cashier_name, (SELECT SUM(quantity) FROM sale_items si WHERE si.sale_id = s.id) AS item_count
         FROM sales s JOIN users u ON u.id = s.user_id ${w}
        ORDER BY s.id DESC LIMIT ? OFFSET ?`,
      [...vals, limit, offset]
    );
    res.json({ data: rows, summary: { revenue: agg.revenue }, pagination: { page, limit, total: agg.total } });
  }
);

/** GET /api/sales/:id  (with items - used for invoice / reprint) */
router.get('/:id', [param('id').isInt({ min: 1 }).toInt()], validate, async (req, res) => {
  const sale = await loadSale(req.params.id);
  if (!sale) throw AppError.notFound('Sale not found');
  if (req.user.role === 'cashier' && sale.user_id !== req.user.id) throw AppError.forbidden();
  if (req.user.role !== 'admin') delete sale.total_cost;
  res.json({ data: sale });
});

/** POST /api/sales/:id/void { reason }  - admin only; restores stock atomically */
router.post(
  '/:id/void',
  authorize('admin'),
  [param('id').isInt({ min: 1 }).toInt(), body('reason').trim().notEmpty().withMessage('Reason is required').isLength({ max: 255 })],
  validate,
  async (req, res) => {
    const id = req.params.id;
    await withTransaction(async (conn) => {
      const [[sale]] = await conn.query('SELECT id, status, invoice_no FROM sales WHERE id = ? FOR UPDATE', [id]);
      if (!sale) throw AppError.notFound('Sale not found');
      if (sale.status === 'void') throw AppError.conflict('Sale is already void');

      const [items] = await conn.query(
        'SELECT product_id, SUM(quantity) AS qty, MAX(unit_cost) AS unit_cost FROM sale_items WHERE sale_id = ? GROUP BY product_id ORDER BY product_id',
        [id]
      );
      const [products] = await conn.query(
        'SELECT id, stock_quantity FROM products WHERE id IN (?) ORDER BY id FOR UPDATE',
        [items.map((i) => i.product_id)]
      );
      const stock = new Map(products.map((p) => [p.id, p.stock_quantity]));
      for (const it of items) {
        const before = stock.get(it.product_id);
        const after = before + Number(it.qty);
        await conn.query('UPDATE products SET stock_quantity = ? WHERE id = ?', [after, it.product_id]);
        await conn.query(
          `INSERT INTO stock_movements (product_id, user_id, type, quantity, stock_before, stock_after, unit_cost, sale_id, note)
           VALUES (?, ?, 'void', ?, ?, ?, ?, ?, ?)`,
          [it.product_id, req.user.id, Number(it.qty), before, after, it.unit_cost, id, `Void ${sale.invoice_no}`]
        );
      }
      await conn.query(
        `UPDATE sales SET status = 'void', voided_by = ?, voided_at = NOW(), void_reason = ? WHERE id = ?`,
        [req.user.id, req.body.reason, id]
      );
    });
    res.json({ data: await loadSale(id) });
  }
);

module.exports = router;
