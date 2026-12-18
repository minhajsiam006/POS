'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { RouteError, parseMoneyCents } = require('./sqlite-catalog-routes');

const ROLES = ['admin', 'cashier', 'stock_manager'];
const PAYMENT_METHODS = ['cash', 'card', 'bank', 'mobile', 'other'];

function parseId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new RouteError(400, `${label} is invalid`);
  return id;
}

function validDate(value) {
  const date = String(value || '');
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new RouteError(400, 'Date must be a valid YYYY-MM-DD date');
  }
  return date;
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

function validatePassword(password, required) {
  if (!password && !required) return;
  if (typeof password !== 'string' || password.length < 8 || password.length > 100
      || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new RouteError(400, 'Password must be 8-100 characters and contain a letter and a number');
  }
}

function publicExpense(row) {
  const result = { ...row, amount: row.amount_cents / 100 };
  delete result.amount_cents;
  return result;
}

function registerAdminRoutes(app, db, authenticate, authorize) {
  const expenses = express.Router();
  expenses.use(authenticate, authorize('admin'));

  expenses.get('/categories', (_req, res) => {
    res.json({ data: db.prepare('SELECT id, name FROM expense_categories ORDER BY name').all() });
  });
  expenses.post('/categories', (req, res) => {
    const name = typeof (req.body || {}).name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 100) throw new RouteError(400, 'Category name is required');
    const inserted = db.prepare('INSERT INTO expense_categories (name) VALUES (?)').run(name);
    res.status(201).json({ data: { id: Number(inserted.lastInsertRowid), name } });
  });
  expenses.delete('/categories/:id', (req, res) => {
    const result = db.prepare('DELETE FROM expense_categories WHERE id = ?').run(parseId(req.params.id, 'Category id'));
    if (!result.changes) throw new RouteError(404, 'Category not found');
    res.status(204).end();
  });

  expenses.get('/', (req, res) => {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const where = [];
    const values = [];
    if (req.query.from) {
      where.push('e.expense_date >= ?');
      values.push(validDate(req.query.from));
    }
    if (req.query.to) {
      where.push('e.expense_date <= ?');
      values.push(validDate(req.query.to));
    }
    if (req.query.from && req.query.to && req.query.from > req.query.to) {
      throw new RouteError(400, 'From date must not be after to date');
    }
    if (req.query.category_id) {
      where.push('e.category_id = ?');
      values.push(parseId(req.query.category_id, 'Category id'));
    }
    if (req.query.search) {
      const search = `%${escapeLike(String(req.query.search).trim().slice(0, 100))}%`;
      where.push("(e.title LIKE ? ESCAPE '\\' OR e.reference LIKE ? ESCAPE '\\' OR e.note LIKE ? ESCAPE '\\')");
      values.push(search, search, search);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const summary = db.prepare(
      `SELECT COUNT(*) AS total, CAST(COALESCE(SUM(e.amount_cents), 0) AS TEXT) AS amount_cents
         FROM expenses e ${clause}`
    ).get(...values);
    const rows = db.prepare(
      `SELECT e.*, c.name AS category_name, u.name AS user_name
         FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id
         LEFT JOIN users u ON u.id = e.user_id
        ${clause} ORDER BY e.expense_date DESC, e.id DESC LIMIT ? OFFSET ?`
    ).all(...values, limit, (page - 1) * limit).map(publicExpense);
    res.json({
      data: rows,
      summary: { amount: Number(BigInt(summary.amount_cents)) / 100 },
      pagination: { page, limit, total: summary.total },
    });
  });

  const expensePayload = (body) => {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 150) throw new RouteError(400, 'Expense title is required');
    const amountCents = parseMoneyCents(body.amount, 'Amount');
    if (!amountCents) throw new RouteError(400, 'Amount must be greater than zero');
    const expenseDate = validDate(body.expense_date);
    const categoryId = body.category_id == null || body.category_id === ''
      ? null
      : parseId(body.category_id, 'Category id');
    const paymentMethod = body.payment_method || 'cash';
    if (!PAYMENT_METHODS.includes(paymentMethod)) throw new RouteError(400, 'Invalid payment method');
    const reference = typeof body.reference === 'string' && body.reference.trim() ? body.reference.trim() : null;
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null;
    if (reference && reference.length > 100) throw new RouteError(400, 'Reference is too long');
    if (note && note.length > 255) throw new RouteError(400, 'Note is too long');
    return { title, amountCents, expenseDate, categoryId, paymentMethod, reference, note };
  };
  const loadExpense = (id) => {
    const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
    if (!row) throw new RouteError(404, 'Expense not found');
    return publicExpense(row);
  };
  expenses.post('/', (req, res) => {
    const expense = expensePayload(req.body || {});
    const inserted = db.prepare(
      `INSERT INTO expenses
        (category_id, user_id, title, amount_cents, expense_date, payment_method, reference, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      expense.categoryId, req.user.id, expense.title, expense.amountCents,
      expense.expenseDate, expense.paymentMethod, expense.reference, expense.note
    );
    res.status(201).json({ data: loadExpense(Number(inserted.lastInsertRowid)) });
  });
  expenses.put('/:id', (req, res) => {
    const id = parseId(req.params.id, 'Expense id');
    const expense = expensePayload(req.body || {});
    const result = db.prepare(
      `UPDATE expenses SET category_id = ?, title = ?, amount_cents = ?, expense_date = ?,
        payment_method = ?, reference = ?, note = ? WHERE id = ?`
    ).run(
      expense.categoryId, expense.title, expense.amountCents, expense.expenseDate,
      expense.paymentMethod, expense.reference, expense.note, id
    );
    if (!result.changes) throw new RouteError(404, 'Expense not found');
    res.json({ data: loadExpense(id) });
  });
  expenses.delete('/:id', (req, res) => {
    const result = db.prepare('DELETE FROM expenses WHERE id = ?').run(parseId(req.params.id, 'Expense id'));
    if (!result.changes) throw new RouteError(404, 'Expense not found');
    res.status(204).end();
  });
  app.use('/api/expenses', expenses);

  const users = express.Router();
  users.use(authenticate, authorize('admin'));
  const safeUserColumns = 'id, name, username, email, role, is_active, last_login_at, created_at';
  users.get('/', (_req, res) => {
    res.json({ data: db.prepare(`SELECT ${safeUserColumns} FROM users ORDER BY name`).all() });
  });
  users.post('/', async (req, res) => {
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const email = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null;
    const role = body.role;
    if (!name || name.length > 100) throw new RouteError(400, 'Name is required');
    if (!/^[a-zA-Z0-9_.-]{3,50}$/.test(username)) throw new RouteError(400, 'Invalid username');
    if (email && (email.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      throw new RouteError(400, 'Invalid email');
    }
    if (!ROLES.includes(role)) throw new RouteError(400, 'Invalid role');
    validatePassword(body.password, true);
    const hash = await bcrypt.hash(body.password, 12);
    const result = db.prepare(
      'INSERT INTO users (name, username, email, role, password_hash) VALUES (?, ?, ?, ?, ?)'
    ).run(name, username, email, role, hash);
    const user = db.prepare(`SELECT ${safeUserColumns} FROM users WHERE id = ?`).get(result.lastInsertRowid);
    res.status(201).json({ data: user });
  });
  users.put('/:id', async (req, res) => {
    const id = parseId(req.params.id, 'User id');
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null;
    const role = body.role;
    const activeValues = [true, false, 'true', 'false', 1, 0, '1', '0'];
    if (!activeValues.includes(body.is_active)) throw new RouteError(400, 'Active status is required');
    const active = body.is_active === true || body.is_active === 'true' || body.is_active === 1 || body.is_active === '1';
    const password = body.password || '';
    if (!name || name.length > 100) throw new RouteError(400, 'Name is required');
    if (email && (email.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      throw new RouteError(400, 'Invalid email');
    }
    if (!ROLES.includes(role)) throw new RouteError(400, 'Invalid role');
    if (id === req.user.id && (role !== 'admin' || !active)) {
      throw new RouteError(400, 'You cannot demote or disable your own account');
    }
    validatePassword(password, false);
    const existing = db.prepare('SELECT id, role, is_active FROM users WHERE id = ?').get(id);
    if (!existing) throw new RouteError(404, 'User not found');
    const securityChanged = Boolean(password) || existing.role !== role || Boolean(existing.is_active) !== active;
    const hash = password ? await bcrypt.hash(password, 12) : null;
    db.prepare(
      `UPDATE users SET name = ?, email = ?, role = ?, is_active = ?,
         password_hash = COALESCE(?, password_hash),
         token_version = token_version + ? WHERE id = ?`
    ).run(name, email, role, active ? 1 : 0, hash, securityChanged ? 1 : 0, id);
    const user = db.prepare(`SELECT ${safeUserColumns} FROM users WHERE id = ?`).get(id);
    res.json({ data: user });
  });
  app.use('/api/users', users);
}

module.exports = { registerAdminRoutes, validDate };
