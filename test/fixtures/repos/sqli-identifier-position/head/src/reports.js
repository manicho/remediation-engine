'use strict';
const { Pool } = require('pg');
const pool = new Pool();

function listBy(column) {
  return pool.query(`SELECT id, name FROM reports ORDER BY ${column}`);
}

module.exports = { listBy };
