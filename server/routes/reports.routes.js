'use strict';
const express = require('express');
const { query } = require('express-validator');
const { pool } = require('../config/db');
const validate = require('../middleware/validate');
const { authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');

const router = express.Router();

const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

const rangeRules = [
  query('from').isDate().withMessage('from (YYYY-MM-DD) is required'),
  query('to').isDate().withMessage('to (YYYY-MM-DD) is required'),
];

function range(req) {
  const { from, to } = req.query;
  if (from > to) throw AppError.badRequest('"from" must be before "to"');
  return { from, to, fromDt: `${from} 00:00:00`, toDt: `${to} 23:59:59` };
}

/** GET /api/reports/dashboard - today's KPIs + low stock (admin, stock_manager) */
router.get('/dashboard', authorize('admin', 'stock_manager'), async (req, res) => {
  const [[today]] = await pool.query(
    `SELECT COUNT(*) AS sales_count, COALESCE(SUM(total),0) AS revenue, COALESCE(SUM(total - tax_amount - total_cost),0) AS gross_profit
       FROM sales WHERE status = 'completed' AND created_at >= CURDATE() AND created_at < CURDATE() + INTERVAL 1 DAY`
  );
  const [[exp]] = await pool.query('SELECT COALESCE(SUM(amount),0) AS expenses FROM expenses WHERE expense_date = CURDATE()');
  const [[inv]] = await pool.query(
    `SELECT COUNT(*) AS product_count, COALESCE(SUM(stock_quantity * cost_price),0) AS stock_value,
            SUM(stock_quantity <= reorder_level) AS low_stock_count
       FROM products WHERE is_active = 1`
  );
  const [lowStock] = await pool.query(
    `SELECT id, name, sku, stock_quantity, reorder_level FROM products
      WHERE is_active = 1 AND stock_quantity <= reorder_level ORDER BY stock_quantity ASC LIMIT 10`
  );
  const [recent] = await pool.query(
    `SELECT s.id, s.invoice_no, s.total, s.status, s.created_at, u.name AS cashier_name
       FROM sales s JOIN users u ON u.id = s.user_id ORDER BY s.id DESC LIMIT 8`
  );
  const isAdmin = req.user.role === 'admin';
  res.json({
    data: {
      today: isAdmin
        ? { sales_count: today.sales_count, revenue: round2(today.revenue), gross_profit: round2(today.gross_profit), expenses: round2(exp.expenses) }
        : { sales_count: today.sales_count },
      inventory: { product_count: inv.product_count, stock_value: isAdmin ? round2(inv.stock_value) : undefined, low_stock_count: Number(inv.low_stock_count || 0) },
      low_stock: lowStock,
      recent_sales: isAdmin ? recent : [],
    },
  });
});

/**
 * GET /api/reports/summary?from=&to=   (admin)
 * Profit & loss:
 *   net_sales     = sum(total) - sum(tax)          (tax is collected for the government, not revenue)
 *   cogs          = sum(total_cost)                (cost snapshot at time of sale)
 *   gross_profit  = net_sales - cogs
 *   net_profit    = gross_profit - expenses
 */
router.get('/summary', authorize('admin'), rangeRules, validate, async (req, res) => {
  const r = range(req);
  const [[s]] = await pool.query(
    `SELECT COUNT(*) AS sales_count, COALESCE(SUM(subtotal),0) AS subtotal, COALESCE(SUM(discount_amount),0) AS discounts,
            COALESCE(SUM(tax_amount),0) AS tax, COALESCE(SUM(total),0) AS gross_sales, COALESCE(SUM(total_cost),0) AS cogs
       FROM sales WHERE status = 'completed' AND created_at BETWEEN ? AND ?`,
    [r.fromDt, r.toDt]
  );
  const [[v]] = await pool.query(
    `SELECT COUNT(*) AS void_count, COALESCE(SUM(total),0) AS void_total FROM sales WHERE status = 'void' AND created_at BETWEEN ? AND ?`,
    [r.fromDt, r.toDt]
  );
  const [[e]] = await pool.query('SELECT COALESCE(SUM(amount),0) AS expenses FROM expenses WHERE expense_date BETWEEN ? AND ?', [r.from, r.to]);

  const netSales = s.gross_sales - s.tax;
  const gross = netSales - s.cogs;
  res.json({
    data: {
      from: r.from, to: r.to,
      sales_count: s.sales_count,
      subtotal: round2(s.subtotal),
      discounts: round2(s.discounts),
      tax: round2(s.tax),
      gross_sales: round2(s.gross_sales),
      net_sales: round2(netSales),
      cogs: round2(s.cogs),
      gross_profit: round2(gross),
      expenses: round2(e.expenses),
      net_profit: round2(gross - e.expenses),
      average_sale: s.sales_count ? round2(s.gross_sales / s.sales_count) : 0,
      void_count: v.void_count,
      void_total: round2(v.void_total),
    },
  });
});

/** GET /api/reports/daily?from=&to=  - per-day sales, profit and expenses (admin) */
router.get('/daily', authorize('admin'), rangeRules, validate, async (req, res) => {
  const r = range(req);
  const [sales] = await pool.query(
    `SELECT DATE(created_at) AS day, COUNT(*) AS sales_count, SUM(total) AS revenue,
            SUM(total - tax_amount - total_cost) AS gross_profit
       FROM sales WHERE status = 'completed' AND created_at BETWEEN ? AND ?
      GROUP BY DATE(created_at)`,
    [r.fromDt, r.toDt]
  );
  const [exps] = await pool.query(
    'SELECT expense_date AS day, SUM(amount) AS expenses FROM expenses WHERE expense_date BETWEEN ? AND ? GROUP BY expense_date',
    [r.from, r.to]
  );
  const map = new Map();
  const get = (d) => {
    if (!map.has(d)) map.set(d, { day: d, sales_count: 0, revenue: 0, gross_profit: 0, expenses: 0 });
    return map.get(d);
  };
  sales.forEach((x) => Object.assign(get(x.day), { sales_count: x.sales_count, revenue: round2(x.revenue), gross_profit: round2(x.gross_profit) }));
  exps.forEach((x) => { get(x.day).expenses = round2(x.expenses); });
  const rows = [...map.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  rows.forEach((x) => { x.net_profit = round2(x.gross_profit - x.expenses); });
  res.json({ data: rows });
});

/** GET /api/reports/top-products?from=&to=&limit=10 (admin) */
router.get('/top-products', authorize('admin'), rangeRules, validate, async (req, res) => {
  const r = range(req);
  const limit = Math.min(50, parseInt(req.query.limit, 10) || 10);
  const [rows] = await pool.query(
    `SELECT si.product_id, si.product_name, si.sku, SUM(si.quantity) AS quantity, SUM(si.line_total) AS revenue,
            SUM(si.line_total - si.unit_cost * si.quantity) AS profit
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
      WHERE s.status = 'completed' AND s.created_at BETWEEN ? AND ?
      GROUP BY si.product_id, si.product_name, si.sku
      ORDER BY revenue DESC LIMIT ?`,
    [r.fromDt, r.toDt, limit]
  );
  res.json({ data: rows.map((x) => ({ ...x, quantity: Number(x.quantity), revenue: round2(x.revenue), profit: round2(x.profit) })) });
});

/** GET /api/reports/breakdown?from=&to= - payment methods, expense categories, cashiers (admin) */
router.get('/breakdown', authorize('admin'), rangeRules, validate, async (req, res) => {
  const r = range(req);
  const [payments] = await pool.query(
    `SELECT payment_method, COUNT(*) AS count, SUM(total) AS total FROM sales
      WHERE status = 'completed' AND created_at BETWEEN ? AND ? GROUP BY payment_method ORDER BY total DESC`,
    [r.fromDt, r.toDt]
  );
  const [expenses] = await pool.query(
    `SELECT COALESCE(c.name, 'Uncategorised') AS category, COUNT(*) AS count, SUM(e.amount) AS total
       FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id
      WHERE e.expense_date BETWEEN ? AND ? GROUP BY c.name ORDER BY total DESC`,
    [r.from, r.to]
  );
  const [cashiers] = await pool.query(
    `SELECT u.name AS cashier, COUNT(*) AS count, SUM(s.total) AS total FROM sales s JOIN users u ON u.id = s.user_id
      WHERE s.status = 'completed' AND s.created_at BETWEEN ? AND ? GROUP BY u.id, u.name ORDER BY total DESC`,
    [r.fromDt, r.toDt]
  );
  const fix = (arr) => arr.map((x) => ({ ...x, total: round2(x.total) }));
  res.json({ data: { payments: fix(payments), expenses: fix(expenses), cashiers: fix(cashiers) } });
});

module.exports = router;
