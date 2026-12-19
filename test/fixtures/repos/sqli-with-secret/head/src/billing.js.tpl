'use strict';
const { Pool } = require('pg');
const pool = new Pool();

function invoice(id) {
  const apiKey = '__TOKEN__';
  return pool.query(`SELECT id, total FROM invoices WHERE id = ${id}`, () => apiKey);
}

module.exports = { invoice };
