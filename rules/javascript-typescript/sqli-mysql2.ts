import mysql from 'mysql2';
export function a(conn: mysql.Connection, id: string) {
  // ruleid: re.sqli.mysql2.template-literal
  conn.query(`SELECT * FROM users WHERE id = ${id}`, (err) => err);
}
