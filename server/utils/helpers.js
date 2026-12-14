'use strict';
/**
 * Money helpers. All arithmetic is done in integer cents to avoid floating
 * point drift (0.1 + 0.2 !== 0.3), then converted back for storage.
 */
const toCents = (v) => Math.round(Number(v || 0) * 100);
const fromCents = (c) => Math.round(c) / 100;

/** Pagination helper from query string */
function paginate(query, defLimit = 25, maxLimit = 200) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || defLimit));
  return { page, limit, offset: (page - 1) * limit };
}

/** Compute EAN-13 check digit for a 12-digit string */
function ean13CheckDigit(d12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

/** Escape LIKE wildcards in user search terms */
const likeEscape = (s) => String(s).replace(/[\\%_]/g, (m) => '\\' + m);

module.exports = { toCents, fromCents, paginate, ean13CheckDigit, likeEscape };
