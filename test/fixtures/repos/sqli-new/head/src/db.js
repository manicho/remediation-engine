'use strict';
const { Pool } = require('pg');
const pool = new Pool();

exports.byId = (id) => pool.query(`SELECT * FROM users WHERE id = ${id}`);
exports.byName = (name) => pool.query("SELECT * FROM users WHERE name = '" + name + "'");
exports.safe = (id) => pool.query('SELECT * FROM users WHERE id = $1', [id]);
