const { Pool } = require('pg');
const pool = new Pool();
async function a(id) {
  // ruleid: re.sqli.pg.template-literal
  return pool.query(`SELECT * FROM users WHERE id = ${id}`);
}
async function b() {
  // ok: re.sqli.pg.template-literal
  return pool.query('SELECT 1');
}
async function c(id) {
  // ok: re.sqli.pg.template-literal
  return pool.query('SELECT * FROM users WHERE id = $1', [id]);
}
async function d(id) {
  // ruleid: re.sqli.pg.string-concat
  return pool.query('SELECT * FROM users WHERE id = ' + id);
}
async function e(name) {
  // ruleid: re.sqli.pg.string-concat
  return pool.query("SELECT * FROM users WHERE name = '" + name + "'");
}
async function f(name, age) {
  // ruleid: re.sqli.pg.string-concat
  return pool.query('SELECT * FROM users WHERE name = ' + name + ' AND age > ' + age);
}
async function g() {
  // ok: re.sqli.pg.string-concat
  return pool.query('SELECT * FROM users ' + 'WHERE active');
}
