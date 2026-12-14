'use strict';
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const config = require('./config/env');
const { pool } = require('./config/db');
const { authenticate } = require('./middleware/auth');
const { notFound, errorHandler } = require('./middleware/errorHandler');

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', config.trustProxy);

// ---------- Security headers (strict CSP: only same-origin scripts) ----------
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"], // label/receipt pages inject @page size rules
        'img-src': ["'self'", 'data:'],
        'connect-src': ["'self'"],
        'upgrade-insecure-requests': config.isProd ? [] : null,
      },
    },
    // HSTS only makes sense once HTTPS is live
    strictTransportSecurity: config.isProd ? { maxAge: 15552000, includeSubDomains: true } : false,
  })
);

// ---------- CORS ----------
// Same-origin requests (frontend served by this app) don't need CORS at all.
// Only origins listed in CORS_ORIGINS may call the API cross-origin.
app.use(
  '/api',
  cors({
    origin(origin, cb) {
      if (!origin || config.corsOrigins.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
  })
);

app.use(compression());
app.use(morgan(config.isProd ? 'combined' : 'dev'));
app.use(express.json({ limit: '200kb' }));

// General API rate limit (per IP)
app.use(
  '/api',
  rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: { message: 'Too many requests, slow down.' } } })
);

// ---------- API routes ----------
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'up', time: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'degraded', db: 'down' });
  }
});

app.use('/api/auth', require('./routes/auth.routes'));
app.use('/api/users', authenticate, require('./routes/users.routes'));
app.use('/api/categories', authenticate, require('./routes/categories.routes'));
app.use('/api/products', authenticate, require('./routes/products.routes'));
app.use('/api/stock', authenticate, require('./routes/stock.routes'));
app.use('/api/sales', authenticate, require('./routes/sales.routes'));
app.use('/api/expenses', authenticate, require('./routes/expenses.routes'));
app.use('/api/reports', authenticate, require('./routes/reports.routes'));
app.use('/api/settings', authenticate, require('./routes/settings.routes'));
app.use('/api', notFound);

// ---------- Frontend (static) ----------
const jsbarcodeDir = path.dirname(require.resolve('jsbarcode/dist/JsBarcode.all.min.js'));
app.use('/vendor/jsbarcode', express.static(jsbarcodeDir, { maxAge: '30d', immutable: true }));
app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    extensions: ['html'], // /pos -> pos.html
    maxAge: config.isProd ? '1h' : 0,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);
app.use(notFound);

app.use(errorHandler);

module.exports = app;
