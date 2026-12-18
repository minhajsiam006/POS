CREATE TABLE data_imports (
  source_fingerprint TEXT PRIMARY KEY,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  record_counts TEXT NOT NULL,
  financial_totals_cents TEXT NOT NULL
);
