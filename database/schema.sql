-- =====================================================================
--  POS & Inventory Management - MySQL 8.0+ schema
--  Engine: InnoDB (required for transactions + row locks)
--  Charset: utf8mb4 (full Unicode, incl. emoji / non-Latin product names)
-- =====================================================================

SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- ---------------------------------------------------------------------
-- Users & roles
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name           VARCHAR(100) NOT NULL,
  username       VARCHAR(50)  NOT NULL,
  email          VARCHAR(150) NULL,
  password_hash  VARCHAR(255) NOT NULL,
  role           ENUM('admin','cashier','stock_manager') NOT NULL DEFAULT 'cashier',
  is_active      TINYINT(1)   NOT NULL DEFAULT 1,
  token_version  INT UNSIGNED NOT NULL DEFAULT 0,   -- bump to invalidate all JWTs of a user
  last_login_at  DATETIME     NULL,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_username (username),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Product categories
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS categories (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(100) NOT NULL,
  description VARCHAR(255) NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_categories_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Products
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  category_id     INT UNSIGNED NULL,
  name            VARCHAR(150) NOT NULL,
  sku             VARCHAR(64)  NOT NULL,
  barcode         VARCHAR(64)  NULL,
  unit            VARCHAR(20)  NOT NULL DEFAULT 'pcs',
  cost_price      DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  selling_price   DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  stock_quantity  INT          NOT NULL DEFAULT 0,
  reorder_level   INT          NOT NULL DEFAULT 5,
  is_active       TINYINT(1)   NOT NULL DEFAULT 1,
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_sku (sku),
  UNIQUE KEY uq_products_barcode (barcode),
  KEY idx_products_name (name),
  KEY idx_products_category (category_id),
  CONSTRAINT fk_products_category FOREIGN KEY (category_id)
    REFERENCES categories(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_products_prices CHECK (cost_price >= 0 AND selling_price >= 0),
  CONSTRAINT chk_products_stock  CHECK (stock_quantity >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Sales (invoice header)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sales (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_no       VARCHAR(32)  NULL,
  user_id          INT UNSIGNED NOT NULL,              -- cashier
  customer_name    VARCHAR(100) NULL,
  customer_phone   VARCHAR(30)  NULL,
  subtotal         DECIMAL(12,2) NOT NULL DEFAULT 0.00, -- sum of line totals (after line discounts)
  discount_type    ENUM('none','percent','fixed') NOT NULL DEFAULT 'none',
  discount_value   DECIMAL(12,2) NOT NULL DEFAULT 0.00, -- % or amount as entered
  discount_amount  DECIMAL(12,2) NOT NULL DEFAULT 0.00, -- resolved money value
  tax_rate         DECIMAL(5,2)  NOT NULL DEFAULT 0.00, -- %
  tax_amount       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  total            DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  total_cost       DECIMAL(12,2) NOT NULL DEFAULT 0.00, -- COGS snapshot for P&L
  payment_method   ENUM('cash','card','mobile','other') NOT NULL DEFAULT 'cash',
  amount_paid      DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  change_due       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  status           ENUM('completed','void') NOT NULL DEFAULT 'completed',
  note             VARCHAR(255) NULL,
  voided_by        INT UNSIGNED NULL,
  voided_at        DATETIME NULL,
  void_reason      VARCHAR(255) NULL,
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sales_invoice (invoice_no),
  KEY idx_sales_created (created_at),
  KEY idx_sales_user (user_id),
  KEY idx_sales_status_created (status, created_at),
  CONSTRAINT fk_sales_user   FOREIGN KEY (user_id)   REFERENCES users(id) ON UPDATE CASCADE,
  CONSTRAINT fk_sales_voider FOREIGN KEY (voided_by) REFERENCES users(id) ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Sale line items (price/cost snapshots so later price edits don't
-- rewrite history)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sale_items (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  sale_id       INT UNSIGNED NOT NULL,
  product_id    INT UNSIGNED NOT NULL,
  product_name  VARCHAR(150) NOT NULL,
  sku           VARCHAR(64)  NOT NULL,
  quantity      INT          NOT NULL,
  unit_price    DECIMAL(12,2) NOT NULL,
  unit_cost     DECIMAL(12,2) NOT NULL,
  discount      DECIMAL(12,2) NOT NULL DEFAULT 0.00,  -- line discount (money)
  line_total    DECIMAL(12,2) NOT NULL,               -- qty*price - discount
  PRIMARY KEY (id),
  KEY idx_sale_items_sale (sale_id),
  KEY idx_sale_items_product (product_id),
  CONSTRAINT fk_sale_items_sale    FOREIGN KEY (sale_id)    REFERENCES sales(id)    ON DELETE CASCADE,
  CONSTRAINT fk_sale_items_product FOREIGN KEY (product_id) REFERENCES products(id) ON UPDATE CASCADE,
  CONSTRAINT chk_sale_items_qty CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Stock movements (immutable audit ledger of every stock change)
--   quantity is signed: +in / -out
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_movements (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id    INT UNSIGNED NOT NULL,
  user_id       INT UNSIGNED NULL,
  type          ENUM('initial','purchase','sale','adjustment','damage','return','void') NOT NULL,
  quantity      INT NOT NULL,
  stock_before  INT NOT NULL,
  stock_after   INT NOT NULL,
  unit_cost     DECIMAL(12,2) NULL,
  sale_id       INT UNSIGNED NULL,
  note          VARCHAR(255) NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_sm_product_created (product_id, created_at),
  KEY idx_sm_type (type),
  KEY idx_sm_sale (sale_id),
  CONSTRAINT fk_sm_product FOREIGN KEY (product_id) REFERENCES products(id) ON UPDATE CASCADE,
  CONSTRAINT fk_sm_user    FOREIGN KEY (user_id)    REFERENCES users(id)    ON DELETE SET NULL,
  CONSTRAINT fk_sm_sale    FOREIGN KEY (sale_id)    REFERENCES sales(id)    ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Expenses
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS expense_categories (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name       VARCHAR(100) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_expense_categories_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS expenses (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  category_id     INT UNSIGNED NULL,
  user_id         INT UNSIGNED NULL,
  title           VARCHAR(150) NOT NULL,
  amount          DECIMAL(12,2) NOT NULL,
  expense_date    DATE NOT NULL,
  payment_method  ENUM('cash','card','bank','mobile','other') NOT NULL DEFAULT 'cash',
  reference       VARCHAR(100) NULL,
  note            VARCHAR(255) NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_expenses_date (expense_date),
  KEY idx_expenses_category (category_id),
  CONSTRAINT fk_expenses_category FOREIGN KEY (category_id) REFERENCES expense_categories(id) ON DELETE SET NULL,
  CONSTRAINT fk_expenses_user     FOREIGN KEY (user_id)     REFERENCES users(id)              ON DELETE SET NULL,
  CONSTRAINT chk_expenses_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Default lookup data
-- ---------------------------------------------------------------------
INSERT IGNORE INTO expense_categories (name) VALUES
  ('Rent'), ('Utilities'), ('Salaries'), ('Supplies'), ('Transport'),
  ('Maintenance'), ('Marketing'), ('Stock Purchase'), ('Other');

INSERT IGNORE INTO categories (name, description) VALUES
  ('General', 'Uncategorised products');
