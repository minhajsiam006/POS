'use strict';

class CommerceError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'CommerceError';
    this.status = status;
  }
}

function assertInteger(value, label, min = 0) {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new CommerceError(400, `${label} is invalid`);
  }
}

function safeSum(values, message) {
  const total = values.reduce((sum, value) => sum + BigInt(value), 0n);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new CommerceError(400, message);
  return Number(total);
}

function safeMultiply(left, right, message) {
  const product = BigInt(left) * BigInt(right);
  if (product > BigInt(Number.MAX_SAFE_INTEGER)) throw new CommerceError(400, message);
  return Number(product);
}

function roundedPercent(amount, percentHundredths) {
  const cents = (BigInt(amount) * BigInt(percentHundredths) + 5000n) / 10000n;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CommerceError(400, 'Calculated amount exceeds supported limits');
  }
  return Number(cents);
}

function createSqliteCommerce(db) {
  const checkoutTransaction = db.transaction((input) => {
    assertInteger(input.userId, 'User id', 1);
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new CommerceError(400, 'Cart is empty');
    }

    const merged = new Map();
    for (const item of input.items) {
      assertInteger(item.productId, 'Product id', 1);
      assertInteger(item.quantity, 'Quantity', 1);
      assertInteger(item.discountCents || 0, 'Line discount');
      const current = merged.get(item.productId) || { quantity: 0, discountCents: 0 };
      current.quantity += item.quantity;
      current.discountCents += item.discountCents || 0;
      if (!Number.isSafeInteger(current.quantity) || !Number.isSafeInteger(current.discountCents)) {
        throw new CommerceError(400, 'Cart values exceed supported limits');
      }
      merged.set(item.productId, current);
    }

    const products = [...merged.entries()]
      .sort(([a], [b]) => a - b)
      .map(([id, item]) => {
        const product = db.prepare(
          `SELECT id, name, sku, selling_price_cents, cost_price_cents, stock_quantity, is_active
             FROM products WHERE id = ?`
        ).get(id);
        if (!product || !product.is_active) throw new CommerceError(400, `Product #${id} is not available`);
        if (product.stock_quantity < item.quantity) {
          throw new CommerceError(409, `Insufficient stock for "${product.name}"`);
        }
        const grossCents = BigInt(product.selling_price_cents) * BigInt(item.quantity);
        if (grossCents > BigInt(Number.MAX_SAFE_INTEGER) || item.discountCents > Number(grossCents)) {
          throw new CommerceError(400, `Discount on "${product.name}" exceeds line total`);
        }
        const gross = Number(grossCents);
        return { ...item, product, grossCents: gross, lineCents: gross - item.discountCents };
      });

    const subtotalCents = safeSum(products.map((item) => item.lineCents), 'Cart total exceeds supported limits');
    const totalCostCents = safeSum(
      products.map((item) => safeMultiply(
        item.product.cost_price_cents, item.quantity, 'Cart total exceeds supported limits'
      )),
      'Cart total exceeds supported limits'
    );

    const discountType = input.discountType || 'none';
    if (!['none', 'percent', 'fixed'].includes(discountType)) {
      throw new CommerceError(400, 'Invalid discount type');
    }
    const discountValueScaled = discountType === 'none' ? 0 : (input.discountValueScaled || 0);
    assertInteger(discountValueScaled, 'Discount value');
    let discountCents = 0;
    if (discountType === 'percent') {
      if (discountValueScaled > 10000) throw new CommerceError(400, 'Discount percent cannot exceed 100');
      discountCents = roundedPercent(subtotalCents, discountValueScaled);
    } else if (discountType === 'fixed') {
      discountCents = Math.min(discountValueScaled, subtotalCents);
    }

    const taxRateScaled = input.taxRateScaled || 0;
    assertInteger(taxRateScaled, 'Tax rate');
    if (taxRateScaled > 10000) throw new CommerceError(400, 'Tax rate cannot exceed 100%');
    const taxCents = roundedPercent(subtotalCents - discountCents, taxRateScaled);
    const totalCents = subtotalCents - discountCents + taxCents;
    const paymentMethod = input.paymentMethod || 'cash';
    if (!['cash', 'card', 'mobile', 'other'].includes(paymentMethod)) {
      throw new CommerceError(400, 'Invalid payment method');
    }
    let paidCents = input.amountPaidCents == null ? totalCents : input.amountPaidCents;
    assertInteger(paidCents, 'Amount paid');
    if (paymentMethod !== 'cash') paidCents = Math.max(paidCents, totalCents);
    if (paidCents < totalCents) throw new CommerceError(400, 'Amount paid is less than total');

    const insertSale = db.prepare(
      `INSERT INTO sales
        (user_id, customer_name, customer_phone, subtotal_cents, discount_type, discount_value_scaled,
         discount_amount_cents, tax_rate_scaled, tax_amount_cents, total_cents, total_cost_cents,
         payment_method, amount_paid_cents, change_due_cents, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const saleResult = insertSale.run(
      input.userId, input.customerName || null, input.customerPhone || null,
      subtotalCents, discountType, discountValueScaled, discountCents, taxRateScaled, taxCents,
      totalCents, totalCostCents, paymentMethod, paidCents, paidCents - totalCents, input.note || null
    );
    const saleId = Number(saleResult.lastInsertRowid);
    const sale = db.prepare('SELECT created_at FROM sales WHERE id = ?').get(saleId);
    const date = sale.created_at.slice(2, 4) + sale.created_at.slice(5, 7) + sale.created_at.slice(8, 10);
    const invoiceNo = `INV-${date}-${String(saleId).padStart(6, '0')}`;
    db.prepare('UPDATE sales SET invoice_no = ? WHERE id = ?').run(invoiceNo, saleId);

    const insertItem = db.prepare(
      `INSERT INTO sale_items
        (sale_id, product_id, product_name, sku, quantity, unit_price_cents, unit_cost_cents, discount_cents, line_total_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateStock = db.prepare('UPDATE products SET stock_quantity = ? WHERE id = ?');
    const insertMovement = db.prepare(
      `INSERT INTO stock_movements
        (product_id, user_id, type, quantity, stock_before, stock_after, unit_cost_cents, sale_id)
       VALUES (?, ?, 'sale', ?, ?, ?, ?, ?)`
    );
    for (const item of products) {
      const { product, quantity } = item;
      const after = product.stock_quantity - quantity;
      insertItem.run(
        saleId, product.id, product.name, product.sku, quantity, product.selling_price_cents,
        product.cost_price_cents, item.discountCents, item.lineCents
      );
      updateStock.run(after, product.id);
      insertMovement.run(
        product.id, input.userId, -quantity, product.stock_quantity, after,
        product.cost_price_cents, saleId
      );
    }
    return { id: saleId, invoiceNo, subtotalCents, discountCents, taxCents, totalCents, paidCents };
  });

  const voidTransaction = db.transaction((saleId, userId, reason) => {
    assertInteger(saleId, 'Sale id', 1);
    assertInteger(userId, 'User id', 1);
    if (typeof reason !== 'string' || reason.trim().length === 0 || reason.length > 255) {
      throw new CommerceError(400, 'Void reason is required');
    }
    const sale = db.prepare('SELECT id, invoice_no, status FROM sales WHERE id = ?').get(saleId);
    if (!sale) throw new CommerceError(404, 'Sale not found');
    if (sale.status === 'void') throw new CommerceError(409, 'Sale is already void');

    const items = db.prepare(
      `SELECT product_id, SUM(quantity) AS quantity, MAX(unit_cost_cents) AS unit_cost_cents
         FROM sale_items WHERE sale_id = ? GROUP BY product_id ORDER BY product_id`
    ).all(saleId);
    const updateStock = db.prepare('UPDATE products SET stock_quantity = stock_quantity + ? WHERE id = ?');
    const insertMovement = db.prepare(
      `INSERT INTO stock_movements
        (product_id, user_id, type, quantity, stock_before, stock_after, unit_cost_cents, sale_id, note)
       VALUES (?, ?, 'void', ?, ?, ?, ?, ?, ?)`
    );
    for (const item of items) {
      const product = db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(item.product_id);
      if (!product) throw new Error(`Missing product ${item.product_id} while voiding sale ${saleId}`);
      const after = product.stock_quantity + item.quantity;
      updateStock.run(item.quantity, item.product_id);
      insertMovement.run(
        item.product_id, userId, item.quantity, product.stock_quantity, after,
        item.unit_cost_cents, saleId, `Void ${sale.invoice_no}`
      );
    }
    db.prepare(
      `UPDATE sales SET status = 'void', voided_by = ?, voided_at = CURRENT_TIMESTAMP, void_reason = ?
        WHERE id = ?`
    ).run(userId, reason.trim(), saleId);
    return { id: saleId, restoredProductCount: items.length };
  });

  const adjustmentTransaction = db.transaction((userId, type, items, note, updateCost) => {
    assertInteger(userId, 'User id', 1);
    if (!['purchase', 'return', 'adjustment', 'damage'].includes(type)) {
      throw new CommerceError(400, 'Invalid movement type');
    }
    if (!Array.isArray(items) || items.length === 0) throw new CommerceError(400, 'At least one item is required');
    const merged = new Map();
    for (const item of items) {
      assertInteger(item.productId, 'Product id', 1);
      if (!Number.isSafeInteger(item.quantity) || item.quantity === 0) {
        throw new CommerceError(400, 'Quantity must be a non-zero whole number');
      }
      if (type !== 'adjustment' && item.quantity < 0) {
        throw new CommerceError(400, 'Quantity must be positive for this movement type');
      }
      const prev = merged.get(item.productId) || { quantity: 0, unitCostCents: null };
      prev.quantity += item.quantity;
      if (!Number.isSafeInteger(prev.quantity)) throw new CommerceError(400, 'Quantity exceeds supported limits');
      if (item.unitCostCents != null) {
        assertInteger(item.unitCostCents, 'Unit cost');
        prev.unitCostCents = item.unitCostCents;
      }
      merged.set(item.productId, prev);
    }

    const result = [];
    for (const [productId, item] of [...merged.entries()].sort(([a], [b]) => a - b)) {
      const product = db.prepare('SELECT id, name, stock_quantity FROM products WHERE id = ?').get(productId);
      if (!product) throw new CommerceError(400, `Product #${productId} not found`);
      const delta = type === 'damage' ? -Math.abs(item.quantity) : item.quantity;
      const after = product.stock_quantity + delta;
      if (!Number.isSafeInteger(after) || after < 0) throw new CommerceError(400, `"${product.name}" would have an invalid stock level`);
      db.prepare('UPDATE products SET stock_quantity = ? WHERE id = ?').run(after, productId);
      if (type === 'purchase' && updateCost && item.unitCostCents != null) {
        db.prepare('UPDATE products SET cost_price_cents = ? WHERE id = ?').run(item.unitCostCents, productId);
      }
      db.prepare(
        `INSERT INTO stock_movements
          (product_id, user_id, type, quantity, stock_before, stock_after, unit_cost_cents, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(productId, userId, type, delta, product.stock_quantity, after, item.unitCostCents, note || null);
      result.push({ productId, name: product.name, stockBefore: product.stock_quantity, stockAfter: after });
    }
    return result;
  });

  return {
    checkout(input) {
      return checkoutTransaction.immediate(input);
    },
    voidSale(saleId, userId, reason) {
      return voidTransaction.immediate(saleId, userId, reason);
    },
    adjustStock(userId, type, items, note, updateCost = false) {
      return adjustmentTransaction.immediate(userId, type, items, note, updateCost);
    },
  };
}

module.exports = { createSqliteCommerce, CommerceError };
