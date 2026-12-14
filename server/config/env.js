'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const env = process.env;

function required(name) {
  const v = env[name];
  if (!v || !String(v).trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return v;
}

const isProd = env.NODE_ENV === 'production';

const config = {
  env: env.NODE_ENV || 'development',
  isProd,
  port: parseInt(env.PORT || '3000', 10),
  trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) || env.TRUST_PROXY : false,
  corsOrigins: (env.CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  db: {
    host: env.DB_HOST || '127.0.0.1',
    port: parseInt(env.DB_PORT || '3306', 10),
    user: required('DB_USER'),
    password: env.DB_PASSWORD || '',
    database: required('DB_NAME'),
    connectionLimit: parseInt(env.DB_CONNECTION_LIMIT || '10', 10),
    timezone: env.DB_TIMEZONE || '+00:00',
  },

  jwt: {
    secret: required('JWT_SECRET'),
    expiresIn: env.JWT_EXPIRES_IN || '12h',
  },
  bcryptRounds: parseInt(env.BCRYPT_ROUNDS || '12', 10),

  shop: {
    name: env.SHOP_NAME || 'My Shop',
    address: env.SHOP_ADDRESS || '',
    phone: env.SHOP_PHONE || '',
    taxId: env.SHOP_TAX_ID || '',
    currency: env.CURRENCY_SYMBOL || '$',
    defaultTaxRate: Number(env.DEFAULT_TAX_RATE || 0),
    receiptWidth: env.RECEIPT_WIDTH === '58' ? 58 : 80,
    receiptFooter: env.RECEIPT_FOOTER || 'Thank you!',
  },
};

if (isProd && config.jwt.secret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters in production');
}

module.exports = config;
