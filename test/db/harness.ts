/**
 * Runs the functions of the quality set against real PostgreSQL and MySQL servers, so that the
 * equivalence V4 asserts on text is also observed in behaviour.
 */
import { createRequire } from 'node:module';
import mysql from 'mysql2/promise';
import pg from 'pg';
import SqlString from 'sqlstring';
import ts from 'typescript';
import { sourceOf } from '../quality/sqli-cases.ts';
import type { SqliCase } from '../quality/sqli-cases.ts';

export type Driver = 'pg' | 'mysql2' | 'mysql2-legacy';

/** Table name → columns and rows. Every run starts from this state. */
export const TABLES: Record<string, [columns: string, rows: (string | number)[][]]> = {
  users: [
    'id int, name varchar(100), email varchar(100)',
    [
      [1, 'ann', 'ann@example.com'],
      [2, 'bob', 'bob@example.com'],
    ],
  ],
  orders: ['id int', [[1], [2]]],
  accounts: [
    'login varchar(100), tenant_id int',
    [
      ['ann', 7],
      ['bob', 8],
    ],
  ],
  products: [
    'id int, title varchar(100)',
    [
      [1, 'red chair'],
      [2, 'blue table'],
    ],
  ],
  tickets: [
    'owner varchar(100), status varchar(100)',
    [
      ['ann', 'open'],
      ['ann', 'closed'],
      ['bob', 'open'],
    ],
  ],
  sessions: ['user_id int', [[1], [2]]],
  files: ['id int', [[1], [2]]],
  sales: [
    'day varchar(20), total int',
    [
      ['2026-01-01', 5],
      ['2026-01-02', 9],
    ],
  ],
  audit: ['actor varchar(100)', [['ann'], ['bob']]],
  invoices: ['id int', [[1], [2]]],
  items: ['sku varchar(100)', [['AB-1'], ['CD-2']]],
  customers: [
    'country varchar(100), plan varchar(100)',
    [
      ['es', 'pro'],
      ['fr', 'free'],
    ],
  ],
  jobs: [
    'id int, seen int',
    [
      [1, 0],
      [2, 0],
    ],
  ],
  coupons: ['code varchar(100)', [['WELCOME'], ['VIP']]],
  posts: ['slug varchar(100)', [['hello'], ['world']]],
};

type Query = (sql: string, ...rest: unknown[]) => unknown;
export interface Client {
  readonly query: Query;
  readonly execute?: Query;
}

export interface Server {
  readonly client: Client;
  readonly reset: () => Promise<void>;
  readonly snapshot: () => Promise<string>;
  readonly close: () => Promise<void>;
}

export async function connect(driver: Driver, url: string): Promise<Server> {
  if (driver === 'pg') {
    const pool = new pg.Pool({ connectionString: url });
    const run = (sql: string) => pool.query(sql).then((r) => r.rows as unknown[]);
    return server(pool as unknown as Client, run, () => pool.end());
  }
  const pool = mysql.createPool(url);
  const run = (sql: string) => pool.query(sql).then(([rows]) => rows as unknown[]);
  const client = driver === 'mysql2' ? (pool as unknown as Client) : expanding(pool);
  return server(client, run, () => pool.end());
}

/**
 * `query()` as mysql2 below 3.17 did it: the same escaper (sqlstring), which writes an object as
 * `key` = value. Reproducing it avoids depending on an old, vulnerable release.
 */
function expanding(pool: mysql.Pool): Client {
  return {
    query: (sql, values) => pool.query(SqlString.format(sql, values as unknown[], false)),
    execute: (sql, values) => pool.execute(sql, values as never),
  };
}

function server(
  client: Client,
  run: (sql: string) => Promise<unknown[]>,
  close: () => Promise<void>,
): Server {
  return {
    client,
    close,
    reset: async () => {
      for (const [table, [columns, rows]] of Object.entries(TABLES)) {
        await run(`DROP TABLE IF EXISTS ${table}`);
        await run(`CREATE TABLE ${table} (${columns})`);
        const values = rows.map(
          (r) => `(${r.map((v) => (typeof v === 'number' ? v : `'${v}'`)).join(', ')})`,
        );
        await run(`INSERT INTO ${table} VALUES ${values.join(', ')}`);
      }
    },
    snapshot: async () => {
      const state: Record<string, string[]> = {};
      for (const table of Object.keys(TABLES)) {
        const rows = await run(`SELECT * FROM ${table}`);
        state[table] = rows.map((r) => JSON.stringify(r)).sort();
      }
      return JSON.stringify(state);
    },
  };
}

/** Evaluates the source of a case with `client` behind `new Pool()` / `createPool()`. */
export function load(c: SqliCase, code: string, name: string, client: Client): unknown {
  const source = `${sourceOf({ ...c, code })}\nmodule.exports.target = ${name};\n`;
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const fakes: Record<string, unknown> = {
    pg: {
      Pool: function Pool() {
        return client;
      },
    },
    'mysql2/promise': { createPool: () => client, default: { createPool: () => client } },
  };
  const real = createRequire(import.meta.url);
  const module = { exports: {} as Record<string, unknown> };
  // The code is the project's own quality set, never external input.
  new Function('require', 'module', 'exports', js)(
    (id: string) => fakes[id] ?? real(id),
    module,
    module.exports,
  );
  return module.exports['target'];
}

/** Driver results reduced to what a caller can observe: rows, or the number of rows affected. */
export function observable(value: unknown): unknown {
  if (Array.isArray(value)) {
    // mysql2: [rows | header, fields]; anything else is already a list of rows.
    if (value.length === 2 && (value[1] === undefined || Array.isArray(value[1]))) {
      return observable(value[0]);
    }
    return value.map((row) => ({ ...(row as object) }));
  }
  if (value && typeof value === 'object') {
    const v = value as { rows?: unknown; rowCount?: unknown; affectedRows?: unknown };
    if ('rows' in v) return { rows: observable(v.rows), count: v.rowCount };
    if ('affectedRows' in v) return { affected: v.affectedRows };
    return { ...v };
  }
  return value ?? null;
}
