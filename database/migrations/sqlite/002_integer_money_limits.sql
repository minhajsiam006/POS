CREATE TRIGGER products_integer_ranges_insert
BEFORE INSERT ON products
WHEN typeof(NEW.cost_price_cents) <> 'integer'
  OR NEW.cost_price_cents NOT BETWEEN 0 AND 999999999999
  OR typeof(NEW.selling_price_cents) <> 'integer'
  OR NEW.selling_price_cents NOT BETWEEN 0 AND 999999999999
  OR typeof(NEW.stock_quantity) <> 'integer'
  OR NEW.stock_quantity NOT BETWEEN 0 AND 2147483647
  OR typeof(NEW.reorder_level) <> 'integer'
  OR NEW.reorder_level NOT BETWEEN 0 AND 2147483647
BEGIN
  SELECT RAISE(ABORT, 'invalid product numeric value');
END;

CREATE TRIGGER products_integer_ranges_update
BEFORE UPDATE ON products
WHEN typeof(NEW.cost_price_cents) <> 'integer'
  OR NEW.cost_price_cents NOT BETWEEN 0 AND 999999999999
  OR typeof(NEW.selling_price_cents) <> 'integer'
  OR NEW.selling_price_cents NOT BETWEEN 0 AND 999999999999
  OR typeof(NEW.stock_quantity) <> 'integer'
  OR NEW.stock_quantity NOT BETWEEN 0 AND 2147483647
  OR typeof(NEW.reorder_level) <> 'integer'
  OR NEW.reorder_level NOT BETWEEN 0 AND 2147483647
BEGIN
  SELECT RAISE(ABORT, 'invalid product numeric value');
END;

CREATE TRIGGER sales_integer_ranges_insert
BEFORE INSERT ON sales
WHEN NEW.subtotal_cents NOT BETWEEN 0 AND 999999999999
  OR NEW.discount_value_scaled NOT BETWEEN 0 AND 999999999999
  OR NEW.discount_amount_cents NOT BETWEEN 0 AND 999999999999
  OR NEW.tax_rate_scaled NOT BETWEEN 0 AND 10000
  OR NEW.tax_amount_cents NOT BETWEEN 0 AND 999999999999
  OR NEW.total_cents NOT BETWEEN 0 AND 999999999999
  OR NEW.total_cost_cents NOT BETWEEN 0 AND 999999999999
  OR NEW.amount_paid_cents NOT BETWEEN 0 AND 999999999999
  OR NEW.change_due_cents NOT BETWEEN 0 AND 999999999999
BEGIN
  SELECT RAISE(ABORT, 'invalid sale amount');
END;

CREATE TRIGGER sale_items_integer_ranges_insert
BEFORE INSERT ON sale_items
WHEN NEW.quantity NOT BETWEEN 1 AND 2147483647
  OR NEW.unit_price_cents NOT BETWEEN 0 AND 999999999999
  OR NEW.unit_cost_cents NOT BETWEEN 0 AND 999999999999
  OR NEW.discount_cents NOT BETWEEN 0 AND 999999999999
  OR NEW.line_total_cents NOT BETWEEN 0 AND 999999999999
BEGIN
  SELECT RAISE(ABORT, 'invalid sale item amount');
END;

CREATE TRIGGER stock_movements_integer_ranges_insert
BEFORE INSERT ON stock_movements
WHEN NEW.quantity NOT BETWEEN -2147483648 AND 2147483647
  OR NEW.stock_before NOT BETWEEN 0 AND 2147483647
  OR NEW.stock_after NOT BETWEEN 0 AND 2147483647
  OR (NEW.unit_cost_cents IS NOT NULL AND NEW.unit_cost_cents NOT BETWEEN 0 AND 999999999999)
BEGIN
  SELECT RAISE(ABORT, 'invalid stock movement value');
END;

CREATE TRIGGER expenses_integer_ranges_insert
BEFORE INSERT ON expenses
WHEN NEW.amount_cents NOT BETWEEN 1 AND 999999999999
BEGIN
  SELECT RAISE(ABORT, 'invalid expense amount');
END;

CREATE TRIGGER expenses_integer_ranges_update
BEFORE UPDATE ON expenses
WHEN NEW.amount_cents NOT BETWEEN 1 AND 999999999999
BEGIN
  SELECT RAISE(ABORT, 'invalid expense amount');
END;
