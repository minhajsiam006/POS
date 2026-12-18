'use strict';

const path = require('path');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');
const { openSqliteDatabase } = require('../database/sqlite');
const { migrateMysqlToSqlite } = require('../database/mysql-to-sqlite');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

function option(name) {
  const index = process.argv.indexOf(name);
  return index < 0 ? null : process.argv[index + 1] || null;
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log('Usage: npm run db:migrate:mysql -- --to <new-sqlite-path> --confirm-read-only-source');
    return;
  }
  const destinationPath = option('--to');
  if (!destinationPath || !process.argv.includes('--confirm-read-only-source')) {
    throw new Error('Provide --to <path> and explicitly confirm the read-only MySQL source with --confirm-read-only-source');
  }

  const required = ['MYSQL_USER', 'MYSQL_DATABASE'];
  for (const name of required) {
    if (!process.env[name]) throw new Error(`Missing required environment variable: ${name}`);
  }
  const host = process.env.MYSQL_HOST || '127.0.0.1';
  const port = Number(process.env.MYSQL_PORT || 3306);
  const database = process.env.MYSQL_DATABASE;
  const source = await mysql.createConnection({
    host,
    port,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD || '',
    database,
    dateStrings: true,
    decimalNumbers: false,
    multipleStatements: false,
    timezone: 'Z',
  });
  let destination;

  try {
    destination = openSqliteDatabase(path.resolve(destinationPath));
    const shopSettings = {
      name: process.env.SHOP_NAME || 'My Shop',
      address: process.env.SHOP_ADDRESS || '',
      phone: process.env.SHOP_PHONE || '',
      taxId: process.env.SHOP_TAX_ID || '',
      currency: process.env.CURRENCY_SYMBOL || '৳',
      currencyCode: process.env.CURRENCY_CODE || 'BDT',
      defaultTaxRate: Number(process.env.DEFAULT_TAX_RATE || 0),
      receiptWidth: process.env.RECEIPT_WIDTH === '58' ? 58 : 80,
      receiptFooter: process.env.RECEIPT_FOOTER || 'Thank you!',
    };
    const result = await migrateMysqlToSqlite({
      source,
      destination,
      sourceKey: `${host}:${port}/${database}`,
      shopSettings,
    });
    console.log('Import completed and validated.');
    console.log(`Record counts: ${JSON.stringify(result.recordCounts)}`);
    console.log(`Financial totals (cents): ${JSON.stringify(result.financialTotalsCents)}`);
  } finally {
    if (destination && destination.open) destination.close();
    await source.end();
  }
}

main().catch((error) => {
  console.error(`MySQL-to-SQLite import failed: ${error.message}`);
  process.exitCode = 1;
});
