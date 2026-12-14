'use strict';
const { validationResult } = require('express-validator');
const AppError = require('../utils/AppError');

/**
 * Usage: router.post('/', [...rules], validate, handler)
 * Collects express-validator errors into a single 422 response.
 */
function validate(req, _res, next) {
  const result = validationResult(req);
  if (result.isEmpty()) return next();
  const details = result.array({ onlyFirstError: true }).map((e) => ({
    field: e.path,
    message: e.msg,
  }));
  const err = new AppError(422, details[0]?.message || 'Validation failed', details);
  next(err);
}

module.exports = validate;
