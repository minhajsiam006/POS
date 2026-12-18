CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) <= 100),
  username TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(username) <= 50),
  email TEXT COLLATE NOCASE UNIQUE CHECK (email IS NULL OR length(email) <= 150),
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'cashier' CHECK (role IN ('admin', 'cashier', 'stock_manager')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  token_version INTEGER NOT NULL DEFAULT 0 CHECK (token_version >= 0),
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(name) <= 100),
  description TEXT CHECK (description IS NULL OR length(description) <= 255),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  category_id INTEGER,
  name TEXT NOT NULL CHECK (length(name) <= 150),
  sku TEXT NOT NULL UNIQUE CHECK (length(sku) <= 64),
  barcode TEXT UNIQUE CHECK (barcode IS NULL OR length(barcode) <= 64),
  unit TEXT NOT NULL DEFAULT 'pcs' CHECK (length(unit) <= 20),
  cost_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(cost_price_cents) = 'integer' AND cost_price_cents >= 0),
  selling_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(selling_price_cents) = 'integer' AND selling_price_cents >= 0),
  stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  reorder_level INTEGER NOT NULL DEFAULT 5 CHECK (reorder_level >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX idx_products_name ON products(name);
CREATE INDEX idx_products_category ON products(category_id);

CREATE TABLE sales (
  id INTEGER PRIMARY KEY,
  invoice_no TEXT UNIQUE CHECK (invoice_no IS NULL OR length(invoice_no) <= 32),
  user_id INTEGER NOT NULL,
  customer_name TEXT CHECK (customer_name IS NULL OR length(customer_name) <= 100),
  customer_phone TEXT CHECK (customer_phone IS NULL OR length(customer_phone) <= 30),
  subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(subtotal_cents) = 'integer' AND subtotal_cents >= 0),
  discount_type TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'percent', 'fixed')),
  discount_value_scaled INTEGER NOT NULL DEFAULT 0 CHECK (typeof(discount_value_scaled) = 'integer' AND discount_value_scaled >= 0),
  discount_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(discount_amount_cents) = 'integer' AND discount_amount_cents >= 0),
  tax_rate_scaled INTEGER NOT NULL DEFAULT 0 CHECK (typeof(tax_rate_scaled) = 'integer' AND tax_rate_scaled >= 0),
  tax_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(tax_amount_cents) = 'integer' AND tax_amount_cents >= 0),
  total_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(total_cents) = 'integer' AND total_cents >= 0),
  total_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(total_cost_cents) = 'integer' AND total_cost_cents >= 0),
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'card', 'mobile', 'other')),
  amount_paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(amount_paid_cents) = 'integer' AND amount_paid_cents >= 0),
  change_due_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(change_due_cents) = 'integer' AND change_due_cents >= 0),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'void')),
  note TEXT CHECK (note IS NULL OR length(note) <= 255),
  voided_by INTEGER,
  voided_at TEXT,
  void_reason TEXT CHECK (void_reason IS NULL OR length(void_reason) <= 255),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE,
  FOREIGN KEY (voided_by) REFERENCES users(id) ON UPDATE CASCADE
);
CREATE INDEX idx_sales_created ON sales(created_at);
CREATE INDEX idx_sales_user ON sales(user_id);
CREATE INDEX idx_sales_status_created ON sales(status, created_at);

CREATE TABLE sale_items (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  product_name TEXT NOT NULL CHECK (length(product_name) <= 150),
  sku TEXT NOT NULL CHECK (length(sku) <= 64),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (typeof(unit_price_cents) = 'integer' AND unit_price_cents >= 0),
  unit_cost_cents INTEGER NOT NULL CHECK (typeof(unit_cost_cents) = 'integer' AND unit_cost_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(discount_cents) = 'integer' AND discount_cents >= 0),
  line_total_cents INTEGER NOT NULL CHECK (typeof(line_total_cents) = 'integer' AND line_total_cents >= 0),
  FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON UPDATE CASCADE
);
CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX idx_sale_items_product ON sale_items(product_id);

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL,
  user_id INTEGER,
  type TEXT NOT NULL CHECK (type IN ('initial', 'purchase', 'sale', 'adjustment', 'damage', 'return', 'void')),
  quantity INTEGER NOT NULL,
  stock_before INTEGER NOT NULL,
  stock_after INTEGER NOT NULL,
  unit_cost_cents INTEGER CHECK (unit_cost_cents IS NULL OR (typeof(unit_cost_cents) = 'integer' AND unit_cost_cents >= 0)),
  sale_id INTEGER,
  note TEXT CHECK (note IS NULL OR length(note) <= 255),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (product_id) REFERENCES products(id) ON UPDATE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE SET NULL
);
CREATE INDEX idx_sm_product_created ON stock_movements(product_id, created_at);
CREATE INDEX idx_sm_type ON stock_movements(type);
CREATE INDEX idx_sm_sale ON stock_movements(sale_id);

CREATE TABLE expense_categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(name) <= 100),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  category_id INTEGER,
  user_id INTEGER,
  title TEXT NOT NULL CHECK (length(title) <= 150),
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  expense_date TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'card', 'bank', 'mobile', 'other')),
  reference TEXT CHECK (reference IS NULL OR length(reference) <= 100),
  note TEXT CHECK (note IS NULL OR length(note) <= 255),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (category_id) REFERENCES expense_categories(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_expenses_date ON expenses(expense_date);
CREATE INDEX idx_expenses_category ON expenses(category_id);

CREATE TRIGGER users_updated_at
AFTER UPDATE ON users
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE users SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TRIGGER categories_updated_at
AFTER UPDATE ON categories
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE categories SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TRIGGER products_updated_at
AFTER UPDATE ON products
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE products SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TRIGGER expenses_updated_at
AFTER UPDATE ON expenses
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE expenses SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

INSERT INTO expense_categories (name) VALUES
  ('Rent'), ('Utilities'), ('Salaries'), ('Supplies'), ('Transport'),
  ('Maintenance'), ('Marketing'), ('Stock Purchase'), ('Other');
INSERT INTO categories (name, description) VALUES ('General', 'Uncategorised products');
