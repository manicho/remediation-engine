'use strict';
const { Pool } = require('pg');
const pool = new Pool();

function ordersOf(customer) {
  return pool.query("SELECT id, total FROM orders WHERE customer = '" + customer + "'");
}

module.exports = { ordersOf };
