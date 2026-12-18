'use strict';

const express = require('express');
const { RouteError } = require('./sqlite-catalog-routes');
const { validDate } = require('./sqlite-admin-routes');

const dollars = (cents) => Number(BigInt(cents || 0)) / 100;

function dateRange(query) {
  const from = validDate(query.from);
  const to = validDate(query.to);
  if (from > to) throw new RouteError(400, '"from" must not be after "to"');
  return { from, to, fromDateTime: `${from} 00:00:00`, toDateTime: `${to} 23:59:59` };
}

function registerReportRoutes(app, db, authenticate, authorize) {
  const reports = express.Router();
  reports.use(authenticate);

  reports.get('/dashboard', authorize('admin', 'stock_manager'), (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const todaySales = db.prepare(
      `SELECT COUNT(*) AS sales_count,
              CAST(COALESCE(SUM(total_cents), 0) AS TEXT) AS revenue_cents,
              CAST(COALESCE(SUM(total_cents - tax_amount_cents - total_cost_cents), 0) AS TEXT) AS profit_cents
         FROM sales
        WHERE status = 'completed' AND created_at >= ? AND created_at < ?`
    ).get(`${today} 00:00:00`, `${today} 23:59:59`);
    const todayExpenses = db.prepare(
      `SELECT CAST(COALESCE(SUM(amount_cents), 0) AS TEXT) AS amount_cents
         FROM expenses WHERE expense_date = ?`
    ).get(today);
    const inventory = db.prepare(
      `SELECT COUNT(*) AS product_count, SUM(stock_quantity <= reorder_level) AS low_stock_count
         FROM products WHERE is_active = 1`
    ).get();
    const stockValueCents = db.prepare(
      'SELECT stock_quantity, cost_price_cents FROM products WHERE is_active = 1'
    ).all().reduce(
      (total, product) => total + BigInt(product.stock_quantity) * BigInt(product.cost_price_cents),
      0n
    );
    const lowStock = db.prepare(
      `SELECT id, name, sku, stock_quantity, reorder_level FROM products
        WHERE is_active = 1 AND stock_quantity <= reorder_level ORDER BY stock_quantity ASC LIMIT 10`
    ).all();
    const recent = db.prepare(
      `SELECT s.id, s.invoice_no, s.total_cents, s.status, s.created_at, u.name AS cashier_name
         FROM sales s JOIN users u ON u.id = s.user_id ORDER BY s.id DESC LIMIT 8`
    ).all().map((sale) => ({
      id: sale.id,
      invoice_no: sale.invoice_no,
      total: dollars(sale.total_cents),
      status: sale.status,
      created_at: sale.created_at,
      cashier_name: sale.cashier_name,
    }));
    const isAdmin = req.user.role === 'admin';
    res.json({
      data: {
        today: isAdmin
          ? {
            sales_count: todaySales.sales_count,
            revenue: dollars(todaySales.revenue_cents),
            gross_profit: dollars(todaySales.profit_cents),
            expenses: dollars(todayExpenses.amount_cents),
          }
          : { sales_count: todaySales.sales_count },
        inventory: {
          product_count: inventory.product_count,
          stock_value: isAdmin ? dollars(stockValueCents) : undefined,
          low_stock_count: Number(inventory.low_stock_count || 0),
        },
        low_stock: lowStock,
        recent_sales: isAdmin ? recent : [],
      },
    });
  });

  reports.get('/summary', authorize('admin'), (req, res) => {
    const range = dateRange(req.query);
    const sales = db.prepare(
      `SELECT COUNT(*) AS sales_count,
              CAST(COALESCE(SUM(subtotal_cents), 0) AS TEXT) AS subtotal,
              CAST(COALESCE(SUM(discount_amount_cents), 0) AS TEXT) AS discounts,
              CAST(COALESCE(SUM(tax_amount_cents), 0) AS TEXT) AS tax,
              CAST(COALESCE(SUM(total_cents), 0) AS TEXT) AS gross_sales,
              CAST(COALESCE(SUM(total_cost_cents), 0) AS TEXT) AS cogs
         FROM sales WHERE status = 'completed' AND created_at BETWEEN ? AND ?`
    ).get(range.fromDateTime, range.toDateTime);
    const voids = db.prepare(
      `SELECT COUNT(*) AS void_count, CAST(COALESCE(SUM(total_cents), 0) AS TEXT) AS void_total
         FROM sales WHERE status = 'void' AND created_at BETWEEN ? AND ?`
    ).get(range.fromDateTime, range.toDateTime);
    const expenses = db.prepare(
      `SELECT CAST(COALESCE(SUM(amount_cents), 0) AS TEXT) AS expenses
         FROM expenses WHERE expense_date BETWEEN ? AND ?`
    ).get(range.from, range.to);
    const subtotal = BigInt(sales.subtotal);
    const discounts = BigInt(sales.discounts);
    const tax = BigInt(sales.tax);
    const grossSales = BigInt(sales.gross_sales);
    const cogs = BigInt(sales.cogs);
    const operatingExpenses = BigInt(expenses.expenses);
    const netSales = grossSales - tax;
    const grossProfit = netSales - cogs;
    res.json({
      data: {
        from: range.from,
        to: range.to,
        sales_count: sales.sales_count,
        subtotal: dollars(subtotal),
        discounts: dollars(discounts),
        tax: dollars(tax),
        gross_sales: dollars(grossSales),
        net_sales: dollars(netSales),
        cogs: dollars(cogs),
        gross_profit: dollars(grossProfit),
        expenses: dollars(operatingExpenses),
        net_profit: dollars(grossProfit - operatingExpenses),
        average_sale: sales.sales_count ? Math.round(Number(grossSales) / sales.sales_count) / 100 : 0,
        void_count: voids.void_count,
        void_total: dollars(voids.void_total),
      },
    });
  });

  reports.get('/daily', authorize('admin'), (req, res) => {
    const range = dateRange(req.query);
    const sales = db.prepare(
      `SELECT DATE(created_at) AS day, COUNT(*) AS sales_count,
              CAST(SUM(total_cents) AS TEXT) AS revenue,
              CAST(SUM(total_cents - tax_amount_cents - total_cost_cents) AS TEXT) AS gross_profit
         FROM sales WHERE status = 'completed' AND created_at BETWEEN ? AND ?
        GROUP BY DATE(created_at)`
    ).all(range.fromDateTime, range.toDateTime);
    const expenses = db.prepare(
      `SELECT expense_date AS day, CAST(SUM(amount_cents) AS TEXT) AS expenses
         FROM expenses WHERE expense_date BETWEEN ? AND ? GROUP BY expense_date`
    ).all(range.from, range.to);
    const rows = new Map();
    const get = (day) => {
      if (!rows.has(day)) rows.set(day, {
        day, sales_count: 0, revenue: 0, gross_profit: 0, expenses: 0,
      });
      return rows.get(day);
    };
    for (const sale of sales) {
      Object.assign(get(sale.day), {
        sales_count: sale.sales_count,
        revenue: dollars(sale.revenue),
        gross_profit: dollars(sale.gross_profit),
      });
    }
    for (const expense of expenses) get(expense.day).expenses = dollars(expense.expenses);
    const data = [...rows.values()].sort((a, b) => a.day.localeCompare(b.day));
    data.forEach((row) => { row.net_profit = row.gross_profit - row.expenses; });
    res.json({ data });
  });

  reports.get('/top-products', authorize('admin'), (req, res) => {
    const range = dateRange(req.query);
    const requestedLimit = Number.parseInt(req.query.limit, 10) || 10;
    const limit = Math.min(50, Math.max(1, requestedLimit));
    const rows = db.prepare(
      `SELECT si.product_id, si.product_name, si.sku, SUM(si.quantity) AS quantity,
              CAST(SUM(si.line_total_cents) AS TEXT) AS revenue,
              CAST(SUM(si.line_total_cents - si.unit_cost_cents * si.quantity) AS TEXT) AS profit
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
        WHERE s.status = 'completed' AND s.created_at BETWEEN ? AND ?
        GROUP BY si.product_id, si.product_name, si.sku
        ORDER BY SUM(si.line_total_cents) DESC LIMIT ?`
    ).all(range.fromDateTime, range.toDateTime, limit);
    res.json({
      data: rows.map((row) => ({
        product_id: row.product_id,
        product_name: row.product_name,
        sku: row.sku,
        quantity: Number(row.quantity),
        revenue: dollars(row.revenue),
        profit: dollars(row.profit),
      })),
    });
  });

  reports.get('/breakdown', authorize('admin'), (req, res) => {
    const range = dateRange(req.query);
    const payments = db.prepare(
      `SELECT payment_method, COUNT(*) AS count, CAST(SUM(total_cents) AS TEXT) AS total
         FROM sales WHERE status = 'completed' AND created_at BETWEEN ? AND ?
        GROUP BY payment_method ORDER BY SUM(total_cents) DESC`
    ).all(range.fromDateTime, range.toDateTime);
    const expenses = db.prepare(
      `SELECT COALESCE(c.name, 'Uncategorised') AS category, COUNT(*) AS count,
              CAST(SUM(e.amount_cents) AS TEXT) AS total
         FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id
        WHERE e.expense_date BETWEEN ? AND ? GROUP BY c.name
        ORDER BY SUM(e.amount_cents) DESC`
    ).all(range.from, range.to);
    const cashiers = db.prepare(
      `SELECT u.name AS cashier, COUNT(*) AS count, CAST(SUM(s.total_cents) AS TEXT) AS total
         FROM sales s JOIN users u ON u.id = s.user_id
        WHERE s.status = 'completed' AND s.created_at BETWEEN ? AND ?
        GROUP BY u.id, u.name ORDER BY SUM(s.total_cents) DESC`
    ).all(range.fromDateTime, range.toDateTime);
    const moneyRows = (rows) => rows.map((row) => ({ ...row, total: dollars(row.total) }));
    res.json({
      data: {
        payments: moneyRows(payments),
        expenses: moneyRows(expenses),
        cashiers: moneyRows(cashiers),
      },
    });
  });

  app.use('/api/reports', reports);
}

module.exports = { registerReportRoutes };
