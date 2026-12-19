'use strict';
const { Pool } = require('pg');
const pool = new Pool();

async function findUser(id) {
  const res = await pool.query(`SELECT id, name FROM users WHERE id = ${id}`);
  return res.rows[0];
}

module.exports = { findUser };
