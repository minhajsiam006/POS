'use strict';
const express = require('express');
const config = require('../config/env');

const router = express.Router();

/** GET /api/settings - shop/receipt settings for the frontend (any logged-in user) */
router.get('/', (_req, res) => {
  res.json({ data: config.shop });
});

module.exports = router;
