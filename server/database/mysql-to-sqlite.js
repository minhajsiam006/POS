'use strict';

const crypto = require('crypto');
const { verifySqliteIntegrity } = require('./sqlite');

const TABLES = [
  'users',
  'categories',
  'expense_categories',
  'products',
  'sales',
  'sale_items',
  'stock_movements',
  'expenses',
];

const EMPTY_SEEDS = {
  categories: ['General'],
  expense_categories: ['Maintenance', 'Marketing', 'Other', 'Rent', 'Salaries', 'Stock Purchase', 'Supplies', 'Transport', 'Utilities'],
};

function sourceFingerprint(sourceKey) {
  if (typeof sourceKey !== 'string' || sourceKey.trim().length === 0) {
    throw new TypeError('A source identifier is required');
  }
  return crypto.createHash('sha256').update(sourceKey.trim()).digest('hex');
}

function integer(value, label) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`Invalid integer in MySQL source field "${label}"`);
  return parsed;
}

function decimalToCents(value, label, allowNull = false) {
  if (value == null && allowNull) return null;
  const text = String(value).trim();
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new Error(`Invalid decimal in MySQL source field "${label}"`);
  const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > 999999999999) {
    throw new Error(`Out-of-range amount in MySQL source field "${label}"`);
  }
  return cents;
}

function percentToScaled(value, label) {
  const text = String(value).trim();
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new Error(`Invalid percentage in MySQL source field "${label}"`);
  const scaled = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(scaled) || scaled > 10000) {
    throw new Error(`Out-of-range percentage in MySQL source field "${label}"`);
  }
  return scaled;
}

function timestamp(value, label) {
  if (value == null) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(`Invalid date in MySQL source field "${label}"`);
    return value.toISOString().slice(0, 19).replace('T', ' ');
  }
  const text = String(value);
  if (!/^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?$/.test(text)) {
    throw new Error(`Invalid date in MySQL source field "${label}"`);
  }
  return text.length === 10 ? `${text} 00:00:00` : text;
}

function jsonSettings(settings) {
  if (settings == null) return null;
  if (typeof settings !== 'object' || Array.isArray(settings)) {
    throw new TypeError('Imported shop settings must be an object');
  }
  const result = {};
  for (const [key, value] of Object.entries(settings)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      result[key] = value;
    } else {
      throw new TypeError(`Invalid shop setting "${key}"`);
    }
  }
  return JSON.stringify(result);
}

function assertEmptyDestination(db) {
  const business = ['users', 'products', 'sales', 'sale_items', 'stock_movements', 'expenses'];
  for (const table of business) {
    if (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count !== 0) {
      throw new Error(`SQLite destination is not empty: ${table} already contains records`);
    }
  }
  if (db.prepare('SELECT COUNT(*) AS count FROM app_settings').get().count !== 0) {
    throw new Error('SQLite destination already has application settings');
  }
  const imports = db.prepare('SELECT COUNT(*) AS count FROM data_imports').get().count;
  if (imports !== 0) throw new Error('SQLite destination already contains an imported source');

  for (const [table, expected] of Object.entries(EMPTY_SEEDS)) {
    const actual = db.prepare(`SELECT name FROM ${table} ORDER BY name`).all().map((row) => row.name);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`SQLite destination contains custom ${table}; import requires a fresh database`);
    }
  }
}

async function readSource(connection) {
  const select = {
    users: `SELECT id, name, username, email, password_hash, role, is_active, token_version,
                   last_login_at, created_at, updated_at FROM users ORDER BY id`,
    categories: 'SELECT id, name, description, created_at, updated_at FROM categories ORDER BY id',
    expense_categories: 'SELECT id, name, created_at FROM expense_categories ORDER BY id',
    products: `SELECT id, category_id, name, sku, barcode, unit, cost_price, selling_price,
                      stock_quantity, reorder_level, is_active, created_at, updated_at
                 FROM products ORDER BY id`,
    sales: `SELECT id, invoice_no, user_id, customer_name, customer_phone, subtotal, discount_type,
                   discount_value, discount_amount, tax_rate, tax_amount, total, total_cost,
                   payment_method, amount_paid, change_due, status, note, voided_by, voided_at,
                   void_reason, created_at FROM sales ORDER BY id`,
    sale_items: `SELECT id, sale_id, product_id, product_name, sku, quantity, unit_price,
                        unit_cost, discount, line_total FROM sale_items ORDER BY id`,
    stock_movements: `SELECT id, product_id, user_id, type, quantity, stock_before, stock_after,
                             unit_cost, sale_id, note, created_at FROM stock_movements ORDER BY id`,
    expenses: `SELECT id, category_id, user_id, title, amount, expense_date, payment_method,
                      reference, note, created_at, updated_at FROM expenses ORDER BY id`,
  };
  const rows = {};
  for (const table of TABLES) {
    const [result] = await connection.query(select[table]);
    rows[table] = result;
  }
  return rows;
}

function sumCents(rows, field) {
  return rows.reduce((total, row) => total + BigInt(row[field]), 0n).toString();
}

function convertRows(source) {
  const converted = {};
  converted.users = source.users.map((row) => ({
    id: integer(row.id, 'users.id'),
    name: row.name,
    username: row.username,
    email: row.email,
    password_hash: row.password_hash,
    role: row.role,
    is_active: integer(row.is_active, 'users.is_active'),
    token_version: integer(row.token_version, 'users.token_version'),
    last_login_at: timestamp(row.last_login_at, 'users.last_login_at'),
    created_at: timestamp(row.created_at, 'users.created_at'),
    updated_at: timestamp(row.updated_at, 'users.updated_at'),
  }));
  converted.categories = source.categories.map((row) => ({
    id: integer(row.id, 'categories.id'), name: row.name, description: row.description,
    created_at: timestamp(row.created_at, 'categories.created_at'),
    updated_at: timestamp(row.updated_at, 'categories.updated_at'),
  }));
  converted.expense_categories = source.expense_categories.map((row) => ({
    id: integer(row.id, 'expense_categories.id'), name: row.name,
    created_at: timestamp(row.created_at, 'expense_categories.created_at'),
  }));
  converted.products = source.products.map((row) => ({
    id: integer(row.id, 'products.id'),
    category_id: row.category_id == null ? null : integer(row.category_id, 'products.category_id'),
    name: row.name,
    sku: row.sku,
    barcode: row.barcode,
    unit: row.unit,
    cost_price_cents: decimalToCents(row.cost_price, 'products.cost_price'),
    selling_price_cents: decimalToCents(row.selling_price, 'products.selling_price'),
    stock_quantity: integer(row.stock_quantity, 'products.stock_quantity'),
    reorder_level: integer(row.reorder_level, 'products.reorder_level'),
    is_active: integer(row.is_active, 'products.is_active'),
    created_at: timestamp(row.created_at, 'products.created_at'),
    updated_at: timestamp(row.updated_at, 'products.updated_at'),
  }));
  converted.sales = source.sales.map((row) => ({
    id: integer(row.id, 'sales.id'),
    invoice_no: row.invoice_no,
    user_id: integer(row.user_id, 'sales.user_id'),
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    subtotal_cents: decimalToCents(row.subtotal, 'sales.subtotal'),
    discount_type: row.discount_type,
    discount_value_scaled: row.discount_type === 'percent'
      ? percentToScaled(row.discount_value, 'sales.discount_value')
      : decimalToCents(row.discount_value, 'sales.discount_value'),
    discount_amount_cents: decimalToCents(row.discount_amount, 'sales.discount_amount'),
    tax_rate_scaled: percentToScaled(row.tax_rate, 'sales.tax_rate'),
    tax_amount_cents: decimalToCents(row.tax_amount, 'sales.tax_amount'),
    total_cents: decimalToCents(row.total, 'sales.total'),
    total_cost_cents: decimalToCents(row.total_cost, 'sales.total_cost'),
    payment_method: row.payment_method,
    amount_paid_cents: decimalToCents(row.amount_paid, 'sales.amount_paid'),
    change_due_cents: decimalToCents(row.change_due, 'sales.change_due'),
    status: row.status,
    note: row.note,
    voided_by: row.voided_by == null ? null : integer(row.voided_by, 'sales.voided_by'),
    voided_at: timestamp(row.voided_at, 'sales.voided_at'),
    void_reason: row.void_reason,
    created_at: timestamp(row.created_at, 'sales.created_at'),
  }));
  converted.sale_items = source.sale_items.map((row) => ({
    id: integer(row.id, 'sale_items.id'),
    sale_id: integer(row.sale_id, 'sale_items.sale_id'),
    product_id: integer(row.product_id, 'sale_items.product_id'),
    product_name: row.product_name,
    sku: row.sku,
    quantity: integer(row.quantity, 'sale_items.quantity'),
    unit_price_cents: decimalToCents(row.unit_price, 'sale_items.unit_price'),
    unit_cost_cents: decimalToCents(row.unit_cost, 'sale_items.unit_cost'),
    discount_cents: decimalToCents(row.discount, 'sale_items.discount'),
    line_total_cents: decimalToCents(row.line_total, 'sale_items.line_total'),
  }));
  converted.stock_movements = source.stock_movements.map((row) => ({
    id: integer(row.id, 'stock_movements.id'),
    product_id: integer(row.product_id, 'stock_movements.product_id'),
    user_id: row.user_id == null ? null : integer(row.user_id, 'stock_movements.user_id'),
    type: row.type,
    quantity: integer(row.quantity, 'stock_movements.quantity'),
    stock_before: integer(row.stock_before, 'stock_movements.stock_before'),
    stock_after: integer(row.stock_after, 'stock_movements.stock_after'),
    unit_cost_cents: decimalToCents(row.unit_cost, 'stock_movements.unit_cost', true),
    sale_id: row.sale_id == null ? null : integer(row.sale_id, 'stock_movements.sale_id'),
    note: row.note,
    created_at: timestamp(row.created_at, 'stock_movements.created_at'),
  }));
  converted.expenses = source.expenses.map((row) => ({
    id: integer(row.id, 'expenses.id'),
    category_id: row.category_id == null ? null : integer(row.category_id, 'expenses.category_id'),
    user_id: row.user_id == null ? null : integer(row.user_id, 'expenses.user_id'),
    title: row.title,
    amount_cents: decimalToCents(row.amount, 'expenses.amount'),
    expense_date: timestamp(row.expense_date, 'expenses.expense_date').slice(0, 10),
    payment_method: row.payment_method,
    reference: row.reference,
    note: row.note,
    created_at: timestamp(row.created_at, 'expenses.created_at'),
    updated_at: timestamp(row.updated_at, 'expenses.updated_at'),
  }));
  return converted;
}

function insertRows(db, table, rows) {
  if (!rows.length) return;
  const columns = Object.keys(rows[0]);
  const statement = db.prepare(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
  );
  for (const row of rows) statement.run(...columns.map((column) => row[column]));
}

function financialTotals(rows) {
  return {
    product_cost_cents: sumCents(rows.products, 'cost_price_cents'),
    product_selling_cents: sumCents(rows.products, 'selling_price_cents'),
    sale_subtotal_cents: sumCents(rows.sales, 'subtotal_cents'),
    sale_discount_cents: sumCents(rows.sales, 'discount_amount_cents'),
    sale_tax_cents: sumCents(rows.sales, 'tax_amount_cents'),
    sale_total_cents: sumCents(rows.sales, 'total_cents'),
    sale_cost_cents: sumCents(rows.sales, 'total_cost_cents'),
    expense_cents: sumCents(rows.expenses, 'amount_cents'),
  };
}

function assertDestinationTotals(db, expected) {
  const actual = {
    product_cost_cents: sumCents(db.prepare('SELECT cost_price_cents FROM products').all(), 'cost_price_cents'),
    product_selling_cents: sumCents(db.prepare('SELECT selling_price_cents FROM products').all(), 'selling_price_cents'),
    sale_subtotal_cents: sumCents(db.prepare('SELECT subtotal_cents FROM sales').all(), 'subtotal_cents'),
    sale_discount_cents: sumCents(db.prepare('SELECT discount_amount_cents FROM sales').all(), 'discount_amount_cents'),
    sale_tax_cents: sumCents(db.prepare('SELECT tax_amount_cents FROM sales').all(), 'tax_amount_cents'),
    sale_total_cents: sumCents(db.prepare('SELECT total_cents FROM sales').all(), 'total_cents'),
    sale_cost_cents: sumCents(db.prepare('SELECT total_cost_cents FROM sales').all(), 'total_cost_cents'),
    expense_cents: sumCents(db.prepare('SELECT amount_cents FROM expenses').all(), 'amount_cents'),
  };
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error('SQLite financial total validation failed');
  }
}

async function migrateMysqlToSqlite({ source, destination, sourceKey, shopSettings = null }) {
  if (!source || typeof source.query !== 'function') throw new TypeError('A MySQL source connection is required');
  if (!destination || typeof destination.prepare !== 'function') throw new TypeError('A SQLite destination is required');
  const fingerprint = sourceFingerprint(sourceKey);
  if (destination.prepare('SELECT 1 FROM data_imports WHERE source_fingerprint = ?').get(fingerprint)) {
    throw new Error('This MySQL source has already been imported');
  }
  assertEmptyDestination(destination);

  let sourceTransaction = false;
  let sourceRows;
  try {
    await source.query('SET TRANSACTION READ ONLY');
    await source.beginTransaction();
    sourceTransaction = true;
    sourceRows = await readSource(source);
    await source.commit();
    sourceTransaction = false;
  } catch (error) {
    if (sourceTransaction) await source.rollback();
    throw error;
  }

  const converted = convertRows(sourceRows);
  const counts = Object.fromEntries(TABLES.map((table) => [table, converted[table].length]));
  const totals = financialTotals(converted);
  const settings = jsonSettings(shopSettings);

  const importTransaction = destination.transaction(() => {
    assertEmptyDestination(destination);
    destination.prepare('DELETE FROM categories').run();
    destination.prepare('DELETE FROM expense_categories').run();
    for (const table of TABLES) insertRows(destination, table, converted[table]);
    if (settings) {
      destination.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('shop', settings);
    }
    const actualCounts = Object.fromEntries(TABLES.map((table) => [
      table,
      destination.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count,
    ]));
    if (JSON.stringify(actualCounts) !== JSON.stringify(counts)) {
      throw new Error('SQLite record-count validation failed');
    }
    assertDestinationTotals(destination, totals);
    verifySqliteIntegrity(destination);
    destination.prepare(
      `INSERT INTO data_imports (source_fingerprint, record_counts, financial_totals_cents)
       VALUES (?, ?, ?)`
    ).run(fingerprint, JSON.stringify(counts), JSON.stringify(totals));
  });
  importTransaction.immediate();
  return { sourceFingerprint: fingerprint, recordCounts: counts, financialTotalsCents: totals };
}

module.exports = {
  migrateMysqlToSqlite,
  sourceFingerprint,
  decimalToCents,
  percentToScaled,
};
