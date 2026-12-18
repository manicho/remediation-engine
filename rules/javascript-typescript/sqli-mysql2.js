const mysql = require('mysql2/promise');
async function a(conn, id) {
  // ruleid: re.sqli.mysql2.template-literal
  return conn.query(`SELECT * FROM users WHERE id = ${id}`);
}
async function b(conn, name) {
  // ruleid: re.sqli.mysql2.string-concat
  return conn.query("SELECT * FROM users WHERE name LIKE '%" + name + "%'");
}
async function c(conn, id) {
  // ok: re.sqli.mysql2.template-literal
  return conn.query('SELECT * FROM users WHERE id = ?', [id]);
}
async function d(conn, id) {
  // ruleid: re.sqli.mysql2.template-literal
  return conn.execute(`SELECT * FROM users WHERE id = ${id}`);
}
