import pg from 'pg';
const pool = new pg.Pool();
export async function a(id: string) {
  // ruleid: re.sqli.pg.template-literal
  return pool.query(`SELECT * FROM users WHERE id = ${id}`, []);
}
export async function d(id: string) {
  // ruleid: re.sqli.pg.string-concat
  return pool.query('SELECT * FROM users WHERE id = ' + id);
}
