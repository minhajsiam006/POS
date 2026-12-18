'use strict';

const express = require('express');
const { RouteError, parseMoneyCents } = require('./sqlite-catalog-routes');

function parseScaledPercent(value, label) {
  const text = String(value == null || value === '' ? '0' : value).trim();
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(text)) throw new RouteError(400, `${label} is invalid`);
  const [whole, fraction = ''] = text.split('.');
  const scaled = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(scaled) || scaled > 10000) throw new RouteError(400, `${label} must be between 0 and 100`);
  return scaled;
}

function parseInteger(value, label, min = 1, max = 2147483647) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new RouteError(400, `${label} is invalid`);
  }
  return number;
}

function parseDate(value, label) {
  const text = String(value || '');
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)
      || Number.isNaN(parsed.getTime())
      || parsed.toISOString().slice(0, 10) !== text) {
    throw new RouteError(400, `${label} must be a valid YYYY-MM-DD date`);
  }
  return text;
}

function parseMoney(cents) {
  return cents == null ? null : cents / 100;
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

function registerSalesStockRoutes(app, db, commerce, authenticate, authorize) {
  const sales = express.Router();
  sales.use(authenticate);

  const loadSale = (saleId) => {
    const sale = db.prepare(
      `SELECT s.*, u.name AS cashier_name, v.name AS voided_by_name
         FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN users v ON v.id = s.voided_by
        WHERE s.id = ?`
    ).get(saleId);
    if (!sale) return null;
    const items = db.prepare(
      `SELECT id, product_id, product_name, sku, quantity, unit_price_cents, unit_cost_cents,
              discount_cents, line_total_cents
         FROM sale_items WHERE sale_id = ? ORDER BY id`
    ).all(saleId);
    const saleData = {
      ...sale,
      subtotal: parseMoney(sale.subtotal_cents),
      discount_value: sale.discount_type === 'percent'
        ? sale.discount_value_scaled / 100
        : parseMoney(sale.discount_value_scaled),
      discount_amount: parseMoney(sale.discount_amount_cents),
      tax_rate: sale.tax_rate_scaled / 100,
      tax_amount: parseMoney(sale.tax_amount_cents),
      total: parseMoney(sale.total_cents),
      total_cost: parseMoney(sale.total_cost_cents),
      amount_paid: parseMoney(sale.amount_paid_cents),
      change_due: parseMoney(sale.change_due_cents),
    };
    for (const key of [
      'subtotal_cents', 'discount_value_scaled', 'discount_amount_cents', 'tax_rate_scaled',
      'tax_amount_cents', 'total_cents', 'total_cost_cents', 'amount_paid_cents',
      'change_due_cents',
    ]) delete saleData[key];
    saleData.items = items.map((item) => ({
        id: item.id,
        product_id: item.product_id,
        product_name: item.product_name,
        sku: item.sku,
        quantity: item.quantity,
        unit_price: parseMoney(item.unit_price_cents),
        discount: parseMoney(item.discount_cents),
        line_total: parseMoney(item.line_total_cents),
      }));
    return saleData;
  };

  sales.post('/', authorize('admin', 'cashier'), (req, res) => {
    const body = req.body || {};
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 300) {
      throw new RouteError(400, 'Cart must contain between 1 and 300 items');
    }
    const discountType = body.discount_type || 'none';
    if (!['none', 'percent', 'fixed'].includes(discountType)) throw new RouteError(400, 'Invalid discount type');
    const discountValueScaled = discountType === 'percent'
      ? parseScaledPercent(body.discount_value, 'Discount percent')
      : discountType === 'fixed' ? parseMoneyCents(body.discount_value == null ? '0' : body.discount_value, 'Discount')
        : 0;
    const taxRateScaled = parseScaledPercent(body.tax_rate, 'Tax rate');
    const paymentMethod = body.payment_method;
    const items = body.items.map((item) => ({
      productId: parseInteger(item.product_id, 'Product id'),
      quantity: parseInteger(item.quantity, 'Quantity', 1, 100000),
      discountCents: item.discount == null ? 0 : parseMoneyCents(item.discount, 'Line discount'),
    }));
    for (const field of ['customer_name', 'customer_phone', 'note']) {
      if (body[field] != null && typeof body[field] !== 'string') throw new RouteError(400, `Invalid ${field}`);
    }
    if (body.customer_name && body.customer_name.length > 100) throw new RouteError(400, 'Customer name is too long');
    if (body.customer_phone && body.customer_phone.length > 30) throw new RouteError(400, 'Customer phone is too long');
    if (body.note && body.note.length > 255) throw new RouteError(400, 'Note is too long');
    const amountPaidCents = body.amount_paid == null || body.amount_paid === ''
      ? null
      : parseMoneyCents(body.amount_paid, 'Amount paid');
    const result = commerce.checkout({
      userId: req.user.id,
      items,
      discountType,
      discountValueScaled,
      taxRateScaled,
      paymentMethod,
      amountPaidCents,
      customerName: body.customer_name || null,
      customerPhone: body.customer_phone || null,
      note: body.note || null,
    });
    res.status(201).json({ data: loadSale(result.id) });
  });

  sales.get('/', (req, res) => {
    const page = parseInteger(req.query.page || '1', 'Page', 1, 1000000000);
    const limit = Math.min(200, parseInteger(req.query.limit || '25', 'Limit', 1, 1000000));
    const where = [];
    const values = [];
    if (req.user.role === 'cashier') {
      where.push('s.user_id = ?');
      values.push(req.user.id);
    }
    if (req.query.from) {
      where.push('s.created_at >= ?');
      values.push(`${parseDate(req.query.from, 'From date')} 00:00:00`);
    }
    if (req.query.to) {
      where.push('s.created_at <= ?');
      values.push(`${parseDate(req.query.to, 'To date')} 23:59:59`);
    }
    if (req.query.from && req.query.to && req.query.from > req.query.to) {
      throw new RouteError(400, 'From date must not be after to date');
    }
    if (req.query.status) {
      if (!['completed', 'void'].includes(req.query.status)) throw new RouteError(400, 'Invalid sale status');
      where.push('s.status = ?');
      values.push(req.query.status);
    }
    if (req.query.search) {
      const search = `%${escapeLike(String(req.query.search).trim().slice(0, 100))}%`;
      where.push("(s.invoice_no LIKE ? ESCAPE '\\' OR s.customer_name LIKE ? ESCAPE '\\' OR s.customer_phone LIKE ? ESCAPE '\\')");
      values.push(search, search, search);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const summary = db.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN s.status = 'completed' THEN s.total_cents ELSE 0 END), 0) AS revenue_cents
         FROM sales s ${clause}`
    ).get(...values);
    const rows = db.prepare(
      `SELECT s.id, s.invoice_no, s.customer_name, s.total_cents, s.payment_method, s.status, s.created_at,
              u.name AS cashier_name, (SELECT SUM(quantity) FROM sale_items si WHERE si.sale_id = s.id) AS item_count
         FROM sales s JOIN users u ON u.id = s.user_id ${clause}
        ORDER BY s.id DESC LIMIT ? OFFSET ?`
    ).all(...values, limit, (page - 1) * limit).map((row) => ({
      ...row,
      total: parseMoney(row.total_cents),
    }));
    rows.forEach((row) => delete row.total_cents);
    res.json({
      data: rows,
      summary: { revenue: parseMoney(summary.revenue_cents) },
      pagination: { page, limit, total: summary.total },
    });
  });

  sales.get('/:id', (req, res) => {
    const id = parseInteger(req.params.id, 'Sale id');
    const sale = loadSale(id);
    if (!sale) throw new RouteError(404, 'Sale not found');
    if (req.user.role === 'cashier' && sale.user_id !== req.user.id) throw new RouteError(403, 'Forbidden');
    if (req.user.role !== 'admin') delete sale.total_cost;
    res.json({ data: sale });
  });

  sales.post('/:id/void', authorize('admin'), (req, res) => {
    const id = parseInteger(req.params.id, 'Sale id');
    const reason = typeof (req.body || {}).reason === 'string' ? req.body.reason : '';
    commerce.voidSale(id, req.user.id, reason);
    res.json({ data: loadSale(id) });
  });
  app.use('/api/sales', sales);

  const stock = express.Router();
  stock.use(authenticate, authorize('admin', 'stock_manager'));
  stock.post('/adjust', (req, res) => {
    const body = req.body || {};
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 500) {
      throw new RouteError(400, 'At least one item is required');
    }
    const items = body.items.map((item) => ({
      productId: parseInteger(item.product_id, 'Product id'),
      quantity: parseInteger(item.quantity, 'Quantity', -1000000, 1000000),
      unitCostCents: item.unit_cost == null || item.unit_cost === ''
        ? null
        : parseMoneyCents(item.unit_cost, 'Unit cost'),
    }));
    const result = commerce.adjustStock(
      req.user.id,
      body.type,
      items,
      typeof body.note === 'string' ? body.note.slice(0, 255) : null,
      body.update_cost === true || body.update_cost === 'true'
    );
    res.status(201).json({
      message: `${result.length} product(s) updated`,
      data: result.map((item) => ({
        product_id: item.productId,
        name: item.name,
        stock_before: item.stockBefore,
        stock_after: item.stockAfter,
      })),
    });
  });
  stock.get('/movements', (req, res) => {
    const page = parseInteger(req.query.page || '1', 'Page', 1, 1000000000);
    const limit = Math.min(200, parseInteger(req.query.limit || '50', 'Limit', 1, 1000000));
    const where = [];
    const values = [];
    if (req.query.product_id) {
      where.push('m.product_id = ?');
      values.push(parseInteger(req.query.product_id, 'Product id'));
    }
    if (req.query.type) {
      const types = ['initial', 'purchase', 'sale', 'adjustment', 'damage', 'return', 'void'];
      if (!types.includes(req.query.type)) throw new RouteError(400, 'Invalid movement type');
      where.push('m.type = ?');
      values.push(req.query.type);
    }
    if (req.query.from) {
      where.push('m.created_at >= ?');
      values.push(`${parseDate(req.query.from, 'From date')} 00:00:00`);
    }
    if (req.query.to) {
      where.push('m.created_at <= ?');
      values.push(`${parseDate(req.query.to, 'To date')} 23:59:59`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS total FROM stock_movements m ${clause}`).get(...values).total;
    const rows = db.prepare(
      `SELECT m.*, m.unit_cost_cents, p.name AS product_name, p.sku, u.name AS user_name, s.invoice_no
         FROM stock_movements m JOIN products p ON p.id = m.product_id
         LEFT JOIN users u ON u.id = m.user_id LEFT JOIN sales s ON s.id = m.sale_id
        ${clause} ORDER BY m.id DESC LIMIT ? OFFSET ?`
    ).all(...values, limit, (page - 1) * limit).map((row) => ({
      ...row,
      unit_cost: parseMoney(row.unit_cost_cents),
    }));
    rows.forEach((row) => delete row.unit_cost_cents);
    res.json({ data: rows, pagination: { page, limit, total } });
  });
  app.use('/api/stock', stock);
}

module.exports = { registerSalesStockRoutes, parseScaledPercent };
