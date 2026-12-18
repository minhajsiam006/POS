'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const JSBARCODE_DIR = path.dirname(require.resolve('jsbarcode/dist/JsBarcode.all.min.js'));
const { registerCatalogRoutes } = require('./database/sqlite-catalog-routes');
const { registerSalesStockRoutes } = require('./database/sqlite-sales-stock-routes');
const { createSqliteCommerce } = require('./database/sqlite-commerce');
const { registerAdminRoutes } = require('./database/sqlite-admin-routes');
const { registerReportRoutes } = require('./database/sqlite-report-routes');
const DUMMY_HASH = bcrypt.hashSync('not-a-real-user-password', 10);

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function validateLocalRequest(req, res, next) {
  const server = req.app.locals.httpServer;
  const address = req.socket.remoteAddress;
  if (!isLoopback(address)) return res.status(403).json({ error: { message: 'Local requests only' } });

  const boundPort = server && server.address() ? server.address().port : null;
  if (!boundPort || req.headers.host !== `127.0.0.1:${boundPort}`) {
    return res.status(403).json({ error: { message: 'Invalid local host' } });
  }
  const origin = req.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${boundPort}`) {
    return res.status(403).json({ error: { message: 'Invalid request origin' } });
  }
  next();
}

function createDesktopApp({ db, jwtSecret, shopDefaults = {} }) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('An initialized SQLite database is required');
  if (typeof jwtSecret !== 'string' || Buffer.byteLength(jwtSecret, 'utf8') < 32) {
    throw new TypeError('A persistent JWT secret of at least 32 bytes is required');
  }

  const app = express();
  const commerce = createSqliteCommerce(db);
  app.disable('x-powered-by');
  app.locals.httpServer = null;
  app.use(validateLocalRequest);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
  }));
  app.use(express.json({ limit: '100kb' }));
  app.use('/api', rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  }));

  const getSetting = (key) => {
    const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : null;
  };
  const initialized = () => db.prepare('SELECT 1 FROM users LIMIT 1').get() != null;
  const signToken = (user) => jwt.sign(
    { sub: user.id, role: user.role, tv: user.token_version },
    jwtSecret,
    { expiresIn: '12h', algorithm: 'HS256' }
  );
  const authenticate = (req, res, next) => {
    const [scheme, token] = String(req.headers.authorization || '').split(' ');
    if (scheme !== 'Bearer' || !token) return res.status(401).json({ error: { message: 'Authentication required' } });
    let payload;
    try {
      payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    } catch (error) {
      return res.status(401).json({
        error: { message: error.name === 'TokenExpiredError' ? 'Session expired' : 'Invalid token' },
      });
    }
    const user = db.prepare(
      'SELECT id, name, username, email, role, is_active, token_version FROM users WHERE id = ?'
    ).get(payload.sub);
    if (!user || !user.is_active || user.token_version !== payload.tv) {
      return res.status(401).json({ error: { message: 'Session is no longer valid' } });
    }
    req.user = user;
    next();
  };
  const authorize = (...roles) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: { message: 'Authentication required' } });
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: { message: 'Forbidden' } });
    next();
  };
  app.locals.authenticate = authenticate;
  app.locals.authorize = authorize;

  app.get('/api/health', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok', db: 'up' });
  });

  app.get('/api/setup/status', (_req, res) => {
    res.json({ initialized: initialized() });
  });

  app.post('/api/setup/initialize', (req, res) => {
    const body = req.body || {};
    const { shopName, adminName, adminUsername, adminPassword } = body;
    const password = typeof adminPassword === 'string' ? adminPassword : '';
    if (initialized()) return res.status(409).json({ error: { message: 'Initial setup is already complete' } });
    if (typeof shopName !== 'string' || !shopName.trim() || shopName.length > 150) {
      return res.status(400).json({ error: { message: 'Shop name is required' } });
    }
    if (typeof adminName !== 'string' || !adminName.trim() || adminName.length > 100) {
      return res.status(400).json({ error: { message: 'Administrator name is required' } });
    }
    if (typeof adminUsername !== 'string' || !/^[a-zA-Z0-9_.-]{3,50}$/.test(adminUsername)) {
      return res.status(400).json({ error: { message: 'Administrator username must be 3-50 valid characters' } });
    }
    if (password.length < 8 || password.length > 100 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      return res.status(400).json({ error: { message: 'Password must be 8-100 characters and contain a letter and a number' } });
    }
    const receiptWidth = Number(body.receiptWidth || 80);
    if (receiptWidth !== 58 && receiptWidth !== 80) {
      return res.status(400).json({ error: { message: 'Receipt width must be 58mm or 80mm' } });
    }
    const defaultTaxRate = body.defaultTaxRate == null || body.defaultTaxRate === ''
      ? 0
      : Number(body.defaultTaxRate);
    if (!Number.isFinite(defaultTaxRate) || defaultTaxRate < 0 || defaultTaxRate > 100) {
      return res.status(400).json({ error: { message: 'Default tax rate must be between 0 and 100%' } });
    }
    const receiptFooter = body.receiptFooter == null ? 'Thank you!' : body.receiptFooter;
    if (typeof receiptFooter !== 'string' || receiptFooter.length > 100) {
      return res.status(400).json({ error: { message: 'Receipt footer must be at most 100 characters' } });
    }

    const hash = bcrypt.hashSync(password, 12);
    const setup = db.transaction(() => {
      if (initialized()) throw Object.assign(new Error('Initial setup is already complete'), { status: 409 });
      const result = db.prepare(
        `INSERT INTO users (name, username, password_hash, role)
         VALUES (?, ?, ?, 'admin')`
      ).run(adminName.trim(), adminUsername, hash);
      const settings = {
        name: shopName.trim(),
        address: typeof body.shopAddress === 'string' ? body.shopAddress.trim().slice(0, 255) : '',
        phone: typeof body.contactNumber === 'string' ? body.contactNumber.trim().slice(0, 30) : '',
        currency: typeof body.currency === 'string' && body.currency.trim() ? body.currency.trim().slice(0, 8) : '৳',
        currencyCode: typeof body.currencyCode === 'string' && body.currencyCode.trim() ? body.currencyCode.trim().slice(0, 3) : 'BDT',
        receiptWidth,
        receiptFooter: receiptFooter.trim() || 'Thank you!',
        defaultTaxRate,
        defaultPrinter: '',
        barcodePrinter: '',
        ...shopDefaults,
      };
      db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('shop', JSON.stringify(settings));
      return Number(result.lastInsertRowid);
    });

    try {
      const userId = setup.immediate();
      res.status(201).json({ initialized: true, userId });
    } catch (error) {
      if (error.status === 409) return res.status(409).json({ error: { message: error.message } });
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return res.status(409).json({ error: { message: 'Administrator username is already in use' } });
      }
      throw error;
    }
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
  });
  app.post('/api/auth/login', loginLimiter, (req, res) => {
    const body = req.body || {};
    const username = typeof body.username === 'string' ? body.username.trim().slice(0, 50) : '';
    const password = typeof body.password === 'string' ? body.password.slice(0, 200) : '';
    const user = db.prepare(
      `SELECT id, name, username, email, role, is_active, password_hash, token_version
         FROM users WHERE username = ?`
    ).get(username);
    const valid = bcrypt.compareSync(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !valid) return res.status(401).json({ error: { message: 'Invalid username or password' } });
    if (!user.is_active) return res.status(403).json({ error: { message: 'This account is disabled' } });
    db.prepare('UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
    const token = signToken(user);
    delete user.password_hash;
    delete user.token_version;
    res.json({ token, user });
  });
  app.get('/api/auth/me', authenticate, (req, res) => {
    const { token_version, ...user } = req.user;
    res.json({ user });
  });
  app.post('/api/auth/change-password', authenticate, (req, res) => {
    const body = req.body || {};
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword.slice(0, 200) : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!bcrypt.compareSync(currentPassword, user.password_hash)) {
      return res.status(400).json({ error: { message: 'Current password is incorrect' } });
    }
    if (newPassword.length < 8 || newPassword.length > 100 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
      return res.status(400).json({ error: { message: 'Password must be 8-100 characters and contain a letter and a number' } });
    }
    const hash = bcrypt.hashSync(newPassword, 12);
    db.prepare(
      'UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?'
    ).run(hash, req.user.id);
    const updatedUser = db.prepare(
      'SELECT id, role, token_version FROM users WHERE id = ?'
    ).get(req.user.id);
    res.json({ message: 'Password changed', token: signToken(updatedUser) });
  });
  app.get('/api/settings', authenticate, (_req, res) => {
    res.json({ data: getSetting('shop') || { ...shopDefaults, currency: '৳', currencyCode: 'BDT' } });
  });
  app.put('/api/settings', authenticate, authorize('admin'), (req, res) => {
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const currency = typeof body.currency === 'string' ? body.currency.trim() : '';
    const currencyCode = typeof body.currencyCode === 'string' ? body.currencyCode.trim().toUpperCase() : '';
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    const receiptFooter = typeof body.receiptFooter === 'string' ? body.receiptFooter.trim() : '';
    const receiptWidth = Number(body.receiptWidth);
    const defaultTaxRate = Number(body.defaultTaxRate);
    const defaultPrinter = typeof body.defaultPrinter === 'string' ? body.defaultPrinter.trim() : '';
    const barcodePrinter = typeof body.barcodePrinter === 'string' ? body.barcodePrinter.trim() : '';
    if (!name || name.length > 150) return res.status(400).json({ error: { message: 'Shop name must be 1-150 characters' } });
    if (!currency || currency.length > 8) return res.status(400).json({ error: { message: 'Currency symbol must be 1-8 characters' } });
    if (!/^[A-Z]{3}$/.test(currencyCode)) return res.status(400).json({ error: { message: 'Currency code must be three letters' } });
    if (address.length > 255 || phone.length > 30) return res.status(400).json({ error: { message: 'Shop address or contact number is too long' } });
    if (receiptWidth !== 58 && receiptWidth !== 80) return res.status(400).json({ error: { message: 'Receipt width must be 58mm or 80mm' } });
    if (!Number.isFinite(defaultTaxRate) || defaultTaxRate < 0 || defaultTaxRate > 100) {
      return res.status(400).json({ error: { message: 'Default tax rate must be between 0 and 100%' } });
    }
    if (receiptFooter.length > 100 || defaultPrinter.length > 256 || barcodePrinter.length > 256) {
      return res.status(400).json({ error: { message: 'Receipt footer or printer name is too long' } });
    }

    const settings = {
      ...(getSetting('shop') || {}),
      name,
      currency,
      currencyCode,
      address,
      phone,
      receiptWidth,
      receiptFooter,
      defaultTaxRate,
      defaultPrinter,
      barcodePrinter,
    };
    db.prepare(
      `INSERT INTO app_settings (key, value) VALUES ('shop', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(JSON.stringify(settings));
    res.json({ data: settings });
  });

  registerCatalogRoutes(app, db, authenticate, authorize);
  registerSalesStockRoutes(app, db, commerce, authenticate, authorize);
  registerAdminRoutes(app, db, authenticate, authorize);
  registerReportRoutes(app, db, authenticate, authorize);
  app.use('/vendor/jsbarcode', express.static(JSBARCODE_DIR, { maxAge: '30d', immutable: true }));
  app.use(express.static(PUBLIC_DIR, { extensions: ['html'], maxAge: 0 }));
  app.use((_req, res) => res.status(404).json({ error: { message: 'Not found' } }));
  app.use((error, _req, res, _next) => {
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { message: 'Malformed JSON body' } });
    }
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ error: { message: 'Request body too large' } });
    }
    const knownStatus = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
    const status = knownStatus
      ? error.status
      : error.code === 'SQLITE_CONSTRAINT_UNIQUE' ? 409
        : error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || error.code === 'SQLITE_CONSTRAINT_CHECK' ? 400
          : 500;
    if (status >= 500) console.error('Desktop API error:', error);
    res.status(status).json({
      error: { message: status === 500 ? 'An unexpected local application error occurred' : error.message },
    });
  });

  return app;
}

module.exports = { createDesktopApp };
