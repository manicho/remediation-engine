'use strict';
const { Pool } = require('pg');
const pool = new Pool();

// Debt that already exists before the pull request.
exports.find = (id) => pool.query('SELECT * FROM users WHERE id = ' + id);
exports.show = (el, html) => {
  el.innerHTML = html;
};
