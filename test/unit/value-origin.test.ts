import { describe, expect, it } from 'vitest';
import { assessSqli } from '../../src/remediation/index.ts';
import { findCalls, hasFixedText, parseSource } from '../../src/shared/index.ts';
import { findingAt } from '../helpers/sqli.ts';
import type { SqliCase } from '../quality/sqli-cases.ts';

const IMPORTS = [
  "import { Pool, escapeIdentifier } from 'pg';",
  "import mysql from 'mysql2/promise';",
  "import format from 'pg-format';",
  "import _ from 'lodash';",
  "import { TABLE as IMPORTED } from './tables';",
  'const db = new Pool();',
].join('\n');

/** Whether the last query of `code` is recognised as fixed text. */
const fixed = (code: string, quote: '"' | '`' = '"'): boolean => {
  const sf = parseSource('a.ts', `${IMPORTS}\n${code}`);
  const call = findCalls(sf, ['query', 'execute']).at(-1);
  if (!call) throw new Error('no query');
  return hasFixedText(call, quote);
};
/** A function that runs a query with `value` interpolated, after `setup`. */
const f = (setup: string, value: string, query = 'SELECT * FROM t WHERE x = ${}'): string =>
  `async function run(req, id, n: number, ids, ...rest) {\n${setup}\nreturn db.query(\`${query.replace('${}', `\${${value}}`)}\`);\n}`;

describe('queries no input can change (ADR-023)', () => {
  it.each<[string, string]>([
    ['a constant', f("const T = 'users';", 'T')],
    ['a module constant', `const COLS = \`id, \${'name'}\`;\n${f('', 'COLS')}`],
    ['a chosen fragment', f('', "req.query.all ? '' : 'AND active'")],
    ['an optional fragment', f('', "req.query.all && 'AND active'")],
    ['a fragment assigned in branches', f("let o; if (id) o = 'ASC'; else o = 'DESC';", 'o')],
    ['an accumulated fragment', f("let w = ''; if (id) w += ' AND a = $1';", 'w')],
    ['a converted number', f('const i = Number(req.params.id);', 'i')],
    ['parsed numbers', f('', 'parseInt(req.query.page, 10) * 20')],
    ['a unary plus', f('', '+id')],
    ['generated placeholders', f('', "ids.map(() => '?').join(', ')")],
    ['numbered placeholders', f('', "ids.map((_, i) => `$${i + 1}`).join(',')")],
    ['filled placeholders', f('', "Array(ids.length).fill('?').join(',')")],
    ['Array.from placeholders', f('', 'Array.from({ length: n }, (_, i) => `$${i + 2}`).join()')],
    ['repeated placeholders', f('', "'?,'.repeat(ids.length).slice(0, -1)")],
    [
      'conditions built step by step',
      f(
        "const w = []; const p = []; if (id) { p.push(id); w.push(`a = $${p.length}`); } w.push('b = 1');",
        "w.join(' AND ')",
      ),
    ],
    ['a rest parameter length', f('', 'rest.length + 1')],
    ['a lookup in a constant', `const O = { a: 'x', b: 'y' };\n${f('', 'O[req.query.o]')}`],
    ['a frozen lookup', `const O = Object.freeze({ a: 'x' } as const);\n${f('', 'O.a')}`],
    ['a nested lookup', `const O = { a: { col: 'x' } };\n${f('', 'O[req.query.o].col')}`],
    ['an enum', `enum C { Id = 'id' }\n${f('', 'C.Id')}`],
    [
      'a loop over constants',
      f("for (const t of ['a', 'b']) { log(t);", 't', 'DELETE FROM ${}') + '}',
    ],
    [
      'entries of a constant',
      f("for (const [k, v] of Object.entries({ a: 'b' })) {", 'k + v') + '}',
    ],
    ['a callback over constants', `['a', 'b'].forEach((t) => db.query(\`DROP TABLE \${t}\`));`],
    ['a local function', f("const now = () => 'now()';", 'now()')],
    [
      'a helper only called with constants',
      `function drop(t) { return db.query(\`DROP TABLE \${t}\`); }\ndrop('a'); drop('b');`,
    ],
    [
      'a private field',
      "class R { private readonly t = 'users'; all() { return db.query(`SELECT * FROM ${this.t}`); } }",
    ],
    ['a name quoted by the connection', f('', 'db.escapeIdentifier(id)', 'SELECT * FROM ${}')],
    ['a name quoted by pg', f('', 'escapeIdentifier(id)', 'SELECT * FROM ${}')],
    ['a name quoted by pg-format', f('', 'format.ident(id)', 'LISTEN ${}')],
    ['names quoted by mysql2', f('', "ids.map((c) => mysql.escapeId(c)).join(', ')", 'SELECT ${}')],
    [
      'a name quoted by hand',
      f('', 'id.replace(/"/g, \'""\')', 'SELECT * FROM t ORDER BY "${}"')
        .replace('"${id', '${`"${id')
        .replace('}"`', '}"`}`'),
    ],
    [
      'a local quoting helper',
      `const q = (s) => '"' + s.replaceAll('"', '""') + '"';\n${f('', 'q(id)', 'SELECT * FROM ${}')}`,
    ],
  ])('%s', (_name, code) => {
    expect(fixed(code)).toBe(true);
  });
});

describe('queries that stay reported', () => {
  it.each<[string, string]>([
    ['a parameter', f('', 'id')],
    ['a parameter typed as a number', f('', 'n')],
    ['a request value', f('', 'req.body.id')],
    ['an imported constant', f('', 'IMPORTED')],
    ['a variable with one unsafe assignment', f("let o = 'ASC'; if (id) o = req.query.o;", 'o')],
    ['an unsafe append', f("let w = 'a'; w += id;", 'w')],
    ['an unsafe default', f('', "id || 'x'")],
    ['an unsafe branch', f('', "n ? 'x' : id")],
    ['a destructured assignment', f("let o = 'a'; [o] = req.body;", 'o')],
    ['a destructured object', f("let o = 'a'; ({ o } = req.body);", 'o')],
    ['a loop assignment', f("let o = 'a'; for (o of ids);", 'o')],
    ['a shadowed constant', `const id2 = 'a';\n${f('{ const id2 = req.body.x;', 'id2')}}`],
    ['a catch variable', f('try { x() } catch (e) {', 'e') + '}'],
    [
      'an unsafe condition among safe ones',
      f("const w = ['a = 1']; w.push(`b = ${id}`);", "w.join(' AND ')"),
    ],
    ['an unsafe element', f("const w = ['a']; w[1] = id;", 'w.join()')],
    ['an array handed to other code', f('const w = []; addFilters(w, req);', 'w.join()')],
    [
      'a nested array handed to other code',
      f('const q = { w: [] }; addFilters(q.w, req);', 'q.w.join()'),
    ],
    [
      'an array modified through another name',
      f("const w = ['a']; const v = w; v.push(id);", 'w.join()'),
    ],
    [
      'a property modified through destructuring',
      f('const q = { w: [] }; const { w } = q; w.push(id);', 'q.w.join()'),
    ],
    ['Object.assign', f("const o = { a: 'x' }; Object.assign(o, req.body);", 'o.a')],
    ['a spread of a request', f("const o = { a: 'x', ...req.body };", 'o.a')],
    [
      'keys of a request',
      f('', "Object.keys(req.body).map((k, i) => `${k} = $${i + 1}`).join(', ')"),
    ],
    ['the length of a request value', f('', 'req.body.ids.length')],
    [
      'a key taken for an index',
      f('const w = []; req.body.forEach((v, k) => w.push(`${k}`));', 'w.join()'),
    ],
    ['a lodash key taken for an index', f('', '_(req.body).map((v, k) => k).join()')],
    ['mapped values', f('', "ids.map((i) => `'${i}'`).join(',')")],
    ['Array of a value', f('', "Array(req.body.n).join('?')")],
    [
      'an exported helper',
      `export function drop(t) { return db.query(\`DROP TABLE \${t}\`); }\ndrop('a');`,
    ],
    [
      'a helper called with a request value',
      `function drop(t) { return db.query(\`DROP TABLE \${t}\`); }\ndrop('a'); drop(req.body.t);`,
    ],
    [
      'a helper passed around',
      `function drop(t) { return db.query(\`DROP TABLE \${t}\`); }\nids.forEach(drop);`,
    ],
    [
      'a public field',
      "class R { t = 'users'; all() { return db.query(`SELECT * FROM ${this.t}`); } }",
    ],
    [
      'a reassigned private field',
      "class R { private t = 'users'; set(v) { this.t = v; } all() { return db.query(`SELECT * FROM ${this.t}`); } }",
    ],
    ['a quoted name inside quotes', f('', 'db.escapeIdentifier(id)', "SELECT '${}'")],
    [
      'a quoted name inside quotes of a variable',
      f('const v = `"${db.escapeIdentifier(id)}"`;', 'v'),
    ],
    ['a quoted name cut short', f('', 'db.escapeIdentifier(id).slice(0, 63)')],
    ['an escaped value (ADR-020)', f('', 'db.escape(id)')],
    ['an HTML escape', f('', '_.escape(id)')],
    [
      'a local function named like the driver',
      f('const escapeIdentifier = (s) => s;', 'escapeIdentifier(id)'),
    ],
    [
      'quotes doubled by hand in a value',
      f("const v = id.replace(/'/g, \"''\");", 'v', "SELECT '${}'"),
    ],
    ['quotes doubled once', f('const v = `"${id.replace(\'"\', \'""\')}"`;', 'v', 'SELECT ${}')],
    ['a regular expression', f('', "id.replace(/;/g, '')")],
    ['an environment variable', f('', 'process.env.SCHEMA')],
    ['a row of another query', f("const { rows } = await db.query('SELECT 1');", 'rows[0].name')],
  ])('%s', (_name, code) => {
    expect(fixed(code)).toBe(false);
  });

  it('does not take double quotes for name quotes in MySQL', () => {
    const code = f('const v = `"${id.replace(/"/g, \'""\')}"`;', 'v', 'SELECT ${}');
    expect(fixed(code, '"')).toBe(true);
    expect(fixed(code, '`')).toBe(false);
  });

  it('gives up on code it cannot follow in a reasonable number of steps', () => {
    const chain = Array.from(
      { length: 14 },
      (_, i) => `const v${i + 1} = v${i} + v${i} + v${i} + v${i};`,
    );
    const started = Date.now();
    expect(fixed(f(`const v0 = 'a';\n${chain.join('\n')}`, 'v14'))).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('values already escaped elsewhere (ADR-023)', () => {
  const detail = (setup: string, value: string): string => {
    const call = `db.query(\`SELECT * FROM t WHERE a = \${${value}}\`)`;
    const code = `const pg = require('pg');\n${setup.includes('run(') ? setup : `function run(name, o) {\n${setup}`}\n  return ${call};\n}`;
    const c: SqliCase = {
      id: 'x',
      driver: 'pg',
      file: 'case.js',
      code,
      call,
      expected: 'declined',
    };
    const assessed = assessSqli(findingAt(c, code), code, 30);
    return 'context' in assessed ? 'sent to the model' : assessed.facts.detail;
  };
  it.each<[string, string, string]>([
    ['a variable', "const v = `'${name.replace(/'/g, \"''\")}'`;", 'v'],
    ['split and join', 'const v = "\'" + name.split("\'").join("\'\'") + "\'";', 'v'],
    ['a later assignment', 'let v = name; v = client.escapeLiteral(v);', 'v'],
    ['a reassigned parameter', 'name = quote(name);', 'name'],
    ['a chain of variables', 'const a = mysql.escape(name); const b = a;', 'b'],
    ['a local helper', "const lit = (s) => `'${s.replaceAll(\"'\", \"''\")}'`;", 'lit(name)'],
    ['a property', 'o.name = escape(o.name);', 'o.name'],
    ['a destructured value', 'const { v } = { v: sanitize(name) };', 'v'],
    ['the caller', 'run(escapeString(x));\nfunction run(name, o) {', 'name'],
  ])('abstains: %s', (_name, setup, value) => {
    expect(detail(setup, value)).toMatch(/already escaped/);
  });
  it.each<[string, string, string]>([
    ['a plain value', 'const v = name.trim();', 'v'],
    ['unescape', 'const v = unescape(name);', 'v'],
    ['a row of a query that escaped', "const r = db.query(format('SELECT %L', name));", 'r.id'],
    ['an unrelated variable', 'const w = escape(name);', 'name'],
  ])('still asks: %s', (_name, setup, value) => {
    expect(detail(setup, value)).toBe('sent to the model');
  });
});
