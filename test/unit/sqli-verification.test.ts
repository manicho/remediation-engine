import { describe, expect, it } from 'vitest';
import type { SqlDriver } from '../../src/domain/index.ts';
import { applyProposal, assessSqli } from '../../src/remediation/index.ts';
import { onlyCallDiffers, parseSource, syntaxError } from '../../src/shared/index.ts';
import { checkParameterization } from '../../src/verification/index.ts';
import { SQLI_CASES, sourceOf } from '../quality/sqli-cases.ts';
import { SQLI_HARD_CASES } from '../quality/sqli-hard-cases.ts';
import type { SqliCase } from '../quality/sqli-cases.ts';
import { findingAt } from '../helpers/sqli.ts';

const wrap = (call: string): string => `function f(a, b, cb) {\n  return db.query(${call});\n}\n`;
const verdict = (before: string, after: string, driver: SqlDriver = 'pg') => {
  const b = wrap(before);
  return checkParameterization('f.js', b, wrap(after), b.indexOf('db.query('), driver);
};

describe('V4 parameterization equivalence', () => {
  it.each<[string, SqlDriver, string, string]>([
    ['R1', 'pg', '`SELECT * FROM t WHERE a = ${a}`', "'SELECT * FROM t WHERE a = $1', [a]"],
    ['R2', 'pg', "`SELECT * FROM t WHERE a = '${a}'`", "'SELECT * FROM t WHERE a = $1', [a]"],
    [
      'R2 concat',
      'mysql2',
      '"SELECT * FROM t WHERE a = \'" + a + "\'"',
      "'SELECT * FROM t WHERE a = ?', [String(a)]",
    ],
    [
      'R3',
      'pg',
      "`SELECT * FROM t WHERE a LIKE '%${a}%'`",
      "'SELECT * FROM t WHERE a LIKE $1', [`%${a}%`]",
    ],
    [
      'existing pg',
      'pg',
      '`SELECT * FROM t WHERE a = ${a} AND b = $1`, [b]',
      "'SELECT * FROM t WHERE a = $2 AND b = $1', [b, a]",
    ],
    [
      'existing mysql2',
      'mysql2',
      '`SELECT * FROM t WHERE b = ? AND a = ${a}`, [b]',
      "'SELECT * FROM t WHERE b = ? AND a = ?', [b, String(a)]",
    ],
    [
      'callback kept',
      'pg',
      "'SELECT * FROM t WHERE a = ' + a, () => cb()",
      "'SELECT * FROM t WHERE a = $1', [a], () => cb()",
    ],
    [
      'backtick literal',
      'pg',
      '`SELECT *\nFROM t\nWHERE a = ${a}`',
      '`SELECT * FROM t WHERE a = $1`, [a]',
    ],
    [
      'unrelated format call',
      'pg',
      "`SELECT * FROM t WHERE a = '${format(a, 'yyyy-MM-dd')}'`",
      "'SELECT * FROM t WHERE a = $1', [format(a, 'yyyy-MM-dd')]",
    ],
    [
      'leading comment and CTE',
      'pg',
      '`/* list */ WITH x AS (SELECT 1) SELECT * FROM x WHERE a = ${a}`',
      "'/* list */ WITH x AS (SELECT 1) SELECT * FROM x WHERE a = $1', [a]",
    ],
    [
      'call result value',
      'pg',
      '`SELECT * FROM t WHERE a = ${f(a)}`',
      "'SELECT * FROM t WHERE a = $1', [f(a)]",
    ],
    ['final semicolon', 'pg', '`SELECT 1 WHERE a = ${a};`', "'SELECT 1 WHERE a = $1;', [a]"],
    [
      'final semicolon after a quoted value',
      'mysql2',
      "`SELECT 1 WHERE b = ? AND a = '${a}';`, [b]",
      "'SELECT 1 WHERE b = ? AND a = ?;', [b, String(a)]",
    ],
    [
      'final semicolon before a line break',
      'pg',
      "`\n  SELECT 1\n  WHERE a LIKE '%${a}%' ;\n`",
      "'SELECT 1 WHERE a LIKE $1 ;', [`%${a}%`]",
    ],
    [
      'final semicolon after a comment',
      'pg',
      '`SELECT 1 WHERE a = ${a} /* one */;`',
      "'SELECT 1 WHERE a = $1 /* one */;', [a]",
    ],
  ])('accepts %s', (_name, driver, before, after) => {
    expect(verdict(before, after, driver)).toEqual({ ok: true });
  });

  const q = "`SELECT * FROM t WHERE a = ${a} AND b = '${b}'`";
  const good = 'SELECT * FROM t WHERE a = $1 AND b = $2';
  it.each<[string, SqlDriver, string, string, string]>([
    ['still interpolated', 'pg', q, q, 'UNSUPPORTED_QUERY_SHAPE'],
    [
      'concatenated literals',
      'pg',
      q,
      `'SELECT * FROM t ' + 'WHERE a = $1 AND b = $2', [a, b]`,
      'UNSUPPORTED_QUERY_SHAPE',
    ],
    ['query moved to a variable', 'pg', q, 'sql, [a, b]', 'UNSUPPORTED_QUERY_SHAPE'],
    [
      'config object form',
      'pg',
      q,
      `{ text: '${good}', values: [a, b] }`,
      'UNSUPPORTED_QUERY_SHAPE',
    ],
    ['clause removed', 'pg', q, "'SELECT * FROM t WHERE a = $1', [a]", 'PLACEHOLDER_MISMATCH'],
    ['clause added', 'pg', q, `'${good} OR 1 = 1', [a, b]`, 'PLACEHOLDER_MISMATCH'],
    [
      'quotes kept',
      'pg',
      q,
      `"SELECT * FROM t WHERE a = $1 AND b = '$2'", [a, b]`,
      'PLACEHOLDER_MISMATCH',
    ],
    [
      'numbers swapped',
      'pg',
      q,
      "'SELECT * FROM t WHERE a = $2 AND b = $1', [a, b]",
      'PLACEHOLDER_MISMATCH',
    ],
    [
      'wrong driver style',
      'pg',
      q,
      "'SELECT * FROM t WHERE a = ? AND b = ?', [a, b]",
      'PLACEHOLDER_MISMATCH',
    ],
    [
      'mysql2 query value left raw',
      'mysql2',
      "`SELECT * FROM t WHERE a = '${a}'`",
      "'SELECT * FROM t WHERE a = ?', [a]",
      'PARAMETER_MISMATCH',
    ],
    [
      'mysql2 query value coerced to something else',
      'mysql2',
      "`SELECT * FROM t WHERE a = '${a}'`",
      "'SELECT * FROM t WHERE a = ?', [Number(a)]",
      'PARAMETER_MISMATCH',
    ],
    [
      'statement that takes no parameters',
      'pg',
      '`SET statement_timeout = ${a}`',
      "'SET statement_timeout = $1', [a]",
      'UNSUPPORTED_INTERPOLATION_CONTEXT',
    ],
    [
      'show statement',
      'mysql2',
      "`SHOW TABLES LIKE '${a}'`",
      "'SHOW TABLES LIKE ?', [String(a)]",
      'UNSUPPORTED_INTERPOLATION_CONTEXT',
    ],
    ...[
      `a.replace(/'/g, "''")`,
      'db.escape(a)',
      "format('%L', a)",
      'String(client.escapeLiteral(a))',
    ].map((e): [string, SqlDriver, string, string, string] => [
      `value already escaped: ${e}`,
      'pg',
      `\`SELECT * FROM t WHERE a = '\${${e}}'\``,
      `'SELECT * FROM t WHERE a = $1', [${e}]`,
      'UNSUPPORTED_INTERPOLATION_CONTEXT',
    ]),
    ['pg style for mysql2', 'mysql2', q, `'${good}', [a, b]`, 'PLACEHOLDER_MISMATCH'],
    ['no parameters', 'pg', q, `'${good}'`, 'PARAMETER_MISMATCH'],
    ['parameters as a variable', 'pg', q, `'${good}', params`, 'PARAMETER_MISMATCH'],
    ['one parameter short', 'pg', q, `'${good}', [a]`, 'PARAMETER_MISMATCH'],
    ['one parameter extra', 'pg', q, `'${good}', [a, b, c]`, 'PARAMETER_MISMATCH'],
    ['parameters reordered', 'pg', q, `'${good}', [b, a]`, 'PARAMETER_MISMATCH'],
    ['different expression', 'pg', q, `'${good}', [a, b.trim()]`, 'PARAMETER_MISMATCH'],
    ['stringified value', 'pg', q, `'${good}', [a, String(b)]`, 'PARAMETER_MISMATCH'],
    ['spread', 'pg', q, `'${good}', [...[a, b]]`, 'PARAMETER_MISMATCH'],
    ['callback dropped', 'pg', `${q}, () => cb()`, `'${good}', [a, b]`, 'PARAMETER_MISMATCH'],
    [
      'callback replaced',
      'pg',
      `${q}, () => cb()`,
      `'${good}', [a, b], () => {}`,
      'PARAMETER_MISMATCH',
    ],
    ['argument added', 'pg', q, `'${good}', [a, b], cb`, 'PARAMETER_MISMATCH'],
    [
      'existing parameter lost',
      'pg',
      '`SELECT 1 WHERE x = $1 AND a = ${a}`, [b]',
      "'SELECT 1 WHERE x = $1 AND a = $2', [a, a]",
      'PARAMETER_MISMATCH',
    ],
    [
      'LIKE without affixes',
      'pg',
      "`SELECT 1 WHERE a LIKE '%${a}%'`",
      "'SELECT 1 WHERE a LIKE $1', [a]",
      'PARAMETER_MISMATCH',
    ],
    [
      'LIKE affix changed',
      'pg',
      "`SELECT 1 WHERE a LIKE '%${a}%'`",
      "'SELECT 1 WHERE a LIKE $1', [`${a}%`]",
      'PARAMETER_MISMATCH',
    ],
    [
      'LIKE affixes left in the SQL',
      'pg',
      "`SELECT 1 WHERE a LIKE '%${a}%'`",
      "`SELECT 1 WHERE a LIKE '%$1%'`, [a]",
      'PLACEHOLDER_MISMATCH',
    ],
    [
      'identifier position',
      'pg',
      '`SELECT * FROM ${a}`',
      "'SELECT * FROM $1', [a]",
      'UNSUPPORTED_INTERPOLATION_CONTEXT',
    ],
    [
      'greater than',
      'pg',
      '`SELECT 1 WHERE x > ${a}`',
      "'SELECT 1 WHERE x > $1', [a]",
      'UNSUPPORTED_INTERPOLATION_CONTEXT',
    ],
    [
      'IN list',
      'pg',
      '`SELECT 1 WHERE x IN (${a})`',
      "'SELECT 1 WHERE x IN ($1)', [a]",
      'UNSUPPORTED_INTERPOLATION_CONTEXT',
    ],
    [
      'multiple statements',
      'pg',
      '`SELECT 1 WHERE x = ${a}; DROP TABLE t`',
      "'SELECT 1 WHERE x = $1; DROP TABLE t', [a]",
      'UNSUPPORTED_QUERY_SHAPE',
    ],
    ...[
      '`SELECT 1 WHERE x = ${a}; DROP TABLE t;`',
      '`SELECT 1; SELECT 2 WHERE x = ${a};`',
      '`SELECT 1 WHERE x = ${a};;`',
      '`SELECT 1 WHERE x = ${a}; -- end`',
      '`SELECT 1 WHERE x = ${a} -- end;`',
      '`SELECT 1 WHERE x = ${a} /* end;`',
      "`SELECT 1 WHERE x = ${a} AND y = ';`",
    ].map((before): [string, SqlDriver, string, string, string] => [
      `a semicolon that is not just the end: ${before}`,
      'pg',
      before,
      `${before.replace('${a}', '$1')}, [a]`,
      'UNSUPPORTED_QUERY_SHAPE',
    ]),
    [
      'final semicolon added',
      'pg',
      '`SELECT 1 WHERE x = ${a}`',
      "'SELECT 1 WHERE x = $1;', [a]",
      'PLACEHOLDER_MISMATCH',
    ],
    [
      'statement added after the final semicolon',
      'pg',
      '`SELECT 1 WHERE x = ${a};`',
      "'SELECT 1 WHERE x = $1; DROP TABLE t;', [a]",
      'PLACEHOLDER_MISMATCH',
    ],
    [
      'bare identifier second argument',
      'pg',
      `${q}, cb`,
      `'${good}', [a, b], cb`,
      'UNSUPPORTED_QUERY_SHAPE',
    ],
  ])('rejects: %s', (_name, driver, before, after, reason) => {
    const result = verdict(before, after, driver);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe(reason);
  });

  it('rejects a change of receiver', () => {
    const before = wrap('`SELECT 1 WHERE x = ${a}`');
    const after = before.replace(/db\.query\(.*\)/, "pg.query('SELECT 1 WHERE x = $1', [a])");
    const r = checkParameterization('f.js', before, after, before.indexOf('db.query('), 'pg');
    expect(r).toMatchObject({ ok: false, reason: 'PARAMETER_MISMATCH' });
  });
});

const ALL_CASES = [...SQLI_CASES, ...SQLI_HARD_CASES].filter((c) => c.expected !== 'abstained');

describe('quality set', () => {
  const assess = (c: SqliCase) => {
    const source = sourceOf(c);
    const assessed = assessSqli(findingAt(c, source), source, 30);
    if (!('context' in assessed)) throw new Error(`${c.id}: ${assessed.facts.code}`);
    return { source, plan: assessed.facts.plan, request: assessed.context.request };
  };

  it('has at least twenty cases, some of which must be declined', () => {
    expect(SQLI_CASES.length).toBeGreaterThanOrEqual(20);
    expect(SQLI_CASES.filter((c) => c.expected === 'declined').length).toBeGreaterThan(0);
    expect(new Set(SQLI_CASES.map((c) => c.id)).size).toBe(SQLI_CASES.length);
  });

  it.each(ALL_CASES.map((c) => [c.id, c] as const))('%s passes the pre-checks', (_id, c) => {
    const { request } = assess(c);
    expect(request.region.code).toContain(c.call);
    expect(syntaxError(c.file, sourceOf(c))).toBeNull();
  });

  it('abstains without asking a model where the value is already escaped', () => {
    const cases = SQLI_HARD_CASES.filter((c) => c.expected === 'abstained');
    expect(cases.length).toBe(2);
    for (const c of cases) expect(() => assess(c)).toThrow('ABSTAIN_PATTERN_NOT_SUPPORTED');
  });

  it.each(ALL_CASES.filter((c) => c.expected === 'proposed').map((c) => [c.id, c] as const))(
    '%s: the reference answer passes and changes only the call',
    (_id, c) => {
      const { source, plan, request } = assess(c);
      const answer = request.region.code.replace(c.call, () => c.fixed as string);
      const patched = applyProposal(source, source, plan, answer);
      expect(patched).toBe(source.replace(c.call, () => c.fixed as string));
      expect(
        checkParameterization(c.file, source, patched, plan.callRange.start, c.driver),
      ).toEqual({ ok: true });
    },
  );
});

describe('strict AST diff (ADR-018)', () => {
  const before = [
    "const { Pool } = require('pg');",
    'const db = new Pool();',
    '',
    'async function find(id, user) {',
    '  if (!user.isAdmin) throw new Error("forbidden");',
    '  const res = await db.query(`SELECT * FROM t WHERE id = ${id}`);',
    '  return res.rows.filter((r) => r.owner === user.id);',
    '}',
    '',
  ].join('\n');
  const after = before.replace(
    '`SELECT * FROM t WHERE id = ${id}`',
    "'SELECT * FROM t WHERE id = $1', [id]",
  );
  const start = before.indexOf('db.query(');
  const differs = (changed: string) =>
    onlyCallDiffers(parseSource('a.js', before), parseSource('a.js', changed), start);

  it('accepts a change inside the target call, whatever the layout and comments', () => {
    expect(differs(after)).not.toBeNull();
    expect(differs(after.replace('  if (!user', '  // checked\n    if (!user'))).not.toBeNull();
    expect(differs(after.replace(/^/, '/** Finds. */\n'))).not.toBeNull();
  });

  it.each<[string, (s: string) => string]>([
    [
      'a removed check',
      (s) => s.replace('  if (!user.isAdmin) throw new Error("forbidden");\n', ''),
    ],
    ['a negated condition', (s) => s.replace('!user.isAdmin', 'user.isAdmin')],
    ['a changed literal', (s) => s.replace('"forbidden"', '"no"')],
    ['an added statement', (s) => s.replace('  return', '  console.log(id);\n  return')],
    ['a changed operator', (s) => s.replace('r.owner === user.id', 'r.owner == user.id')],
    ['const turned into let', (s) => s.replace('const res', 'let res')],
    ['a changed signature', (s) => s.replace('(id, user)', '(id, user, extra)')],
    ['async dropped', (s) => s.replace('async function', 'function')],
    ['a new import', (s) => `const fs = require('fs');\n${s}`],
    ['a changed receiver', (s) => s.replace('db.query(', 'other.query(')],
    ['await dropped', (s) => s.replace('await db', 'db')],
  ])('rejects %s', (_name, change) => {
    expect(change(after)).not.toBe(after);
    expect(differs(change(after))).toBeNull();
  });

  it('keeps CRLF files CRLF and leaves a stale call alone', () => {
    const crlf = before.replace(/\n/g, '\r\n');
    const source = { ...findingAt(SQLI_CASES[0] as SqliCase, sourceOf(SQLI_CASES[0] as SqliCase)) };
    const location = { filePath: 'a.js', startLine: 6, endLine: 6, startColumn: 21 };
    const assessed = assessSqli({ ...source, location }, crlf, 30);
    if (!('context' in assessed)) throw new Error(assessed.facts.code);
    const { plan } = assessed.facts;
    const code = assessed.context.request.region.code.replace(
      '`SELECT * FROM t WHERE id = ${id}`',
      "'SELECT * FROM t WHERE id = $1', [id]",
    );
    const patched = applyProposal(crlf, crlf, plan, code.replace(/\r/g, ''));
    expect(patched).toBe(after.replace(/\n/g, '\r\n'));
  });
});
