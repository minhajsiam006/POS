'use strict';

const express = require('express');

class RouteError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseInteger(value, name, min, max) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new RouteError(400, `${name} is invalid`);
  }
  return parsed;
}

function parseMoneyCents(value, name) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new RouteError(400, `${name} is invalid`);
  }
  const text = String(value).trim();
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) throw new RouteError(400, `${name} is invalid`);
  const [whole, fraction = ''] = text.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > 999999999999) throw new RouteError(400, `${name} is out of range`);
  return cents;
}

function displayMoney(cents) {
  return cents / 100;
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

function registerCatalogRoutes(app, db, authenticate, authorize) {
  const categories = express.Router();
  categories.use(authenticate);
  categories.get('/', (_req, res) => {
    const data = db.prepare(
      `SELECT c.id, c.name, c.description, COUNT(p.id) AS product_count
         FROM categories c LEFT JOIN products p ON p.category_id = c.id
        GROUP BY c.id ORDER BY c.name`
    ).all();
    res.json({ data });
  });
  categories.post('/', authorize('admin', 'stock_manager'), (req, res) => {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body.description === 'string' ? req.body.description.trim() : null;
    if (!name || name.length > 100) throw new RouteError(400, 'Category name is required and must be at most 100 characters');
    if (description && description.length > 255) throw new RouteError(400, 'Description is too long');
    const result = db.prepare('INSERT INTO categories (name, description) VALUES (?, ?)').run(name, description || null);
    res.status(201).json({ data: { id: Number(result.lastInsertRowid), name, description: description || null } });
  });
  categories.put('/:id', authorize('admin', 'stock_manager'), (req, res) => {
    const id = parseInteger(req.params.id, 'Category id', 1, Number.MAX_SAFE_INTEGER);
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body.description === 'string' ? req.body.description.trim() : null;
    if (!name || name.length > 100) throw new RouteError(400, 'Category name is required and must be at most 100 characters');
    if (description && description.length > 255) throw new RouteError(400, 'Description is too long');
    const result = db.prepare('UPDATE categories SET name = ?, description = ? WHERE id = ?').run(name, description || null, id);
    if (!result.changes) throw new RouteError(404, 'Category not found');
    res.json({ data: { id, name, description: description || null } });
  });
  categories.delete('/:id', authorize('admin'), (req, res) => {
    const id = parseInteger(req.params.id, 'Category id', 1, Number.MAX_SAFE_INTEGER);
    const result = db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    if (!result.changes) throw new RouteError(404, 'Category not found');
    res.status(204).end();
  });
  app.use('/api/categories', categories);

  const products = express.Router();
  products.use(authenticate);
  const selectProducts = `
    SELECT p.id, p.category_id, c.name AS category_name, p.name, p.sku, p.barcode, p.unit,
           p.cost_price_cents, p.selling_price_cents, p.stock_quantity, p.reorder_level, p.is_active,
           p.created_at, p.updated_at
      FROM products p LEFT JOIN categories c ON c.id = p.category_id`;
  const shapeProduct = (user, product) => {
    const result = {
      ...product,
      cost_price: displayMoney(product.cost_price_cents),
      selling_price: displayMoney(product.selling_price_cents),
    };
    delete result.cost_price_cents;
    delete result.selling_price_cents;
    if (user.role === 'cashier') delete result.cost_price;
    return result;
  };
  const loadProduct = (user, id) => {
    const product = db.prepare(`${selectProducts} WHERE p.id = ?`).get(id);
    if (!product) throw new RouteError(404, 'Product not found');
    return shapeProduct(user, product);
  };
  const productManage = authorize('admin', 'stock_manager');

  products.get('/', (req, res) => {
    const page = Math.max(1, parseInteger(req.query.page || '1', 'Page', 1, 1000000000));
    const limit = Math.min(200, Math.max(1, parseInteger(req.query.limit || '25', 'Limit', 1, 1000000)));
    const where = [];
    const values = [];
    const status = req.query.status || 'active';
    if (!['active', 'inactive', 'all'].includes(status)) throw new RouteError(400, 'Invalid status filter');
    if (status !== 'all') where.push(`p.is_active = ${status === 'active' ? 1 : 0}`);
    if (req.query.search) {
      const search = `%${escapeLike(String(req.query.search).trim().slice(0, 100))}%`;
      where.push("(p.name LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\' OR p.barcode LIKE ? ESCAPE '\\')");
      values.push(search, search, search);
    }
    if (req.query.category_id) {
      where.push('p.category_id = ?');
      values.push(parseInteger(req.query.category_id, 'Category id', 1, Number.MAX_SAFE_INTEGER));
    }
    if (req.query.low_stock === '1') where.push('p.stock_quantity <= p.reorder_level');
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS total FROM products p ${clause}`).get(...values).total;
    const rows = db.prepare(`${selectProducts} ${clause} ORDER BY p.name LIMIT ? OFFSET ?`)
      .all(...values, limit, (page - 1) * limit);
    res.json({
      data: rows.map((row) => shapeProduct(req.user, row)),
      pagination: { page, limit, total },
    });
  });
  products.get('/lookup/:code', (req, res) => {
    const code = String(req.params.code || '').trim();
    if (!code || code.length > 64) throw new RouteError(400, 'Invalid product code');
    const product = db.prepare(
      `${selectProducts} WHERE p.barcode = ? OR p.sku = ? ORDER BY (p.barcode = ?) DESC LIMIT 1`
    ).get(code, code, code);
    if (!product) throw new RouteError(404, `No product found for code "${code}"`);
    res.json({ data: shapeProduct(req.user, product) });
  });
  products.post('/generate-barcode', productManage, (_req, res) => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const digits = `20${Math.floor(Math.random() * 10)}${Array.from(
        { length: 9 }, () => Math.floor(Math.random() * 10)
      ).join('')}`;
      const code = digits + String((10 - [...digits].reduce(
        (sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 1 : 3), 0
      ) % 10) % 10);
      if (!db.prepare('SELECT 1 FROM products WHERE barcode = ?').get(code)) {
        return res.json({ data: { barcode: code } });
      }
    }
    throw new Error('Could not generate a unique barcode after 20 attempts');
  });
  products.get('/:id', (req, res) => {
    const id = parseInteger(req.params.id, 'Product id', 1, Number.MAX_SAFE_INTEGER);
    res.json({ data: loadProduct(req.user, id) });
  });
  products.post('/', productManage, (req, res) => {
    const body = req.body || {};
    const product = validateProduct(body);
    const initialStock = body.initial_stock == null || body.initial_stock === ''
      ? 0
      : parseInteger(body.initial_stock, 'Initial stock', 0, 10000000);
    const create = db.transaction(() => {
      const result = db.prepare(
        `INSERT INTO products
          (category_id, name, sku, barcode, unit, cost_price_cents, selling_price_cents,
           stock_quantity, reorder_level, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        product.categoryId, product.name, product.sku, product.barcode, product.unit,
        product.costPriceCents, product.sellingPriceCents, initialStock, product.reorderLevel, product.isActive
      );
      const id = Number(result.lastInsertRowid);
      if (initialStock > 0) {
        db.prepare(
          `INSERT INTO stock_movements
            (product_id, user_id, type, quantity, stock_before, stock_after, unit_cost_cents, note)
           VALUES (?, ?, 'initial', ?, 0, ?, ?, 'Opening stock')`
        ).run(id, req.user.id, initialStock, initialStock, product.costPriceCents);
      }
      return id;
    });
    const id = create.immediate();
    res.status(201).json({ data: loadProduct(req.user, id) });
  });
  products.put('/:id', productManage, (req, res) => {
    const id = parseInteger(req.params.id, 'Product id', 1, Number.MAX_SAFE_INTEGER);
    const product = validateProduct(req.body || {});
    const result = db.prepare(
      `UPDATE products
          SET category_id = ?, name = ?, sku = ?, barcode = ?, unit = ?, cost_price_cents = ?,
              selling_price_cents = ?, reorder_level = ?, is_active = ?
        WHERE id = ?`
    ).run(
      product.categoryId, product.name, product.sku, product.barcode, product.unit,
      product.costPriceCents, product.sellingPriceCents, product.reorderLevel, product.isActive, id
    );
    if (!result.changes) throw new RouteError(404, 'Product not found');
    res.json({ data: loadProduct(req.user, id) });
  });
  products.delete('/:id', authorize('admin'), (req, res) => {
    const id = parseInteger(req.params.id, 'Product id', 1, Number.MAX_SAFE_INTEGER);
    const product = db.prepare('SELECT id FROM products WHERE id = ?').get(id);
    if (!product) throw new RouteError(404, 'Product not found');
    const used = db.prepare(
      `SELECT (SELECT COUNT(*) FROM sale_items WHERE product_id = ?) +
              (SELECT COUNT(*) FROM stock_movements WHERE product_id = ? AND type <> 'initial') AS count`
    ).get(id, id).count;
    if (used > 0) {
      db.prepare('UPDATE products SET is_active = 0 WHERE id = ?').run(id);
      return res.json({ message: 'Product has history, so it was deactivated instead of deleted' });
    }
    const remove = db.transaction(() => {
      db.prepare('DELETE FROM stock_movements WHERE product_id = ?').run(id);
      db.prepare('DELETE FROM products WHERE id = ?').run(id);
    });
    remove.immediate();
    res.json({ message: 'Product deleted' });
  });
  app.use('/api/products', products);
}

function validateProduct(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const sku = typeof body.sku === 'string' ? body.sku.trim() : '';
  const barcode = typeof body.barcode === 'string' && body.barcode.trim() ? body.barcode.trim() : null;
  const unit = typeof body.unit === 'string' && body.unit.trim() ? body.unit.trim() : 'pcs';
  if (!name || name.length > 150) throw new RouteError(400, 'Product name is required');
  if (!/^[A-Za-z0-9._\-/]{1,64}$/.test(sku)) throw new RouteError(400, 'Invalid SKU');
  if (barcode && !/^[A-Za-z0-9\-. $/+%]{1,64}$/.test(barcode)) throw new RouteError(400, 'Invalid barcode');
  if (unit.length > 20) throw new RouteError(400, 'Unit is too long');

  let categoryId = null;
  if (body.category_id != null && body.category_id !== '') {
    categoryId = parseInteger(body.category_id, 'Category id', 1, Number.MAX_SAFE_INTEGER);
  }
  const costPriceCents = parseMoneyCents(body.cost_price, 'Cost price');
  const sellingPriceCents = parseMoneyCents(body.selling_price, 'Selling price');
  const reorderLevel = body.reorder_level == null || body.reorder_level === ''
    ? 5
    : parseInteger(body.reorder_level, 'Reorder level', 0, 1000000);
  const isActive = body.is_active === false || body.is_active === 'false' ? 0 : 1;
  return { name, sku, barcode, unit, categoryId, costPriceCents, sellingPriceCents, reorderLevel, isActive };
}

module.exports = { registerCatalogRoutes, RouteError, parseMoneyCents };
