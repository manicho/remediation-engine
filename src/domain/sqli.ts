import type { SqlDriver } from './remediation.ts';

/**
 * Pure rules about where an interpolated value sits inside a SQL query (docs §13.7). The same
 * rules gate the call to the agent (P2) and verify its answer (V4).
 */

export interface SqlTransformation {
  /** Query text expected after parameterization. */
  readonly query: string;
  /** Expected parameters in order: an element of the original array, or an interpolation. */
  readonly params: readonly ExpectedParam[];
}

export type ExpectedParam =
  | { readonly kind: 'existing'; readonly index: number }
  | {
      readonly kind: 'expression';
      readonly index: number;
      /** Literal text around the value inside a `LIKE` pattern (rule R3). */
      readonly prefix: string;
      readonly suffix: string;
    };

export type SqlRejection =
  | 'IDENTIFIER_POSITION'
  | 'MULTIPLE_STATEMENTS'
  | 'UNSUPPORTED_STATEMENT'
  | 'UNSUPPORTED_CONTEXT'
  | 'UNSUPPORTED_PLACEHOLDERS';

type Lexical = 'code' | 'single' | 'double' | 'backtick' | 'line-comment' | 'block-comment';

/** Lexical state at the end of `text`, starting from `state`; counts `?` outside quotes. */
function lex(text: string, state: Lexical): { state: Lexical; marks: number } {
  let s = state;
  let marks = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    const next = text[i + 1];
    if (s === 'code') {
      if (c === "'") s = 'single';
      else if (c === '"') s = 'double';
      else if (c === '`') s = 'backtick';
      else if ((c === '-' && next === '-') || c === '#') s = 'line-comment';
      else if (c === '/' && next === '*') s = 'block-comment';
      else if (c === '?') marks++;
    } else if (s === 'line-comment') {
      if (c === '\n') s = 'code';
    } else if (s === 'block-comment') {
      if (c === '*' && next === '/') {
        s = 'code';
        i++;
      }
    } else if (
      (s === 'single' && c === "'") ||
      (s === 'double' && c === '"') ||
      (s === 'backtick' && c === '`')
    ) {
      if (next === c) i++;
      else s = 'code';
    }
  }
  return { state: s, marks };
}

const IDENTIFIER_BEFORE =
  /(\b(from|join|into|update|table|select|order\s+by|group\s+by)\s+|\.)$|\border\s+by\b[^=()]*$/i;

/**
 * Statements that accept bound values. `SET`, `SHOW`, DDL and the like take none: a placeholder
 * there is a syntax error.
 */
const DML = /^(\s|\(|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(select|insert|update|delete|replace|with)\b/i;

export const normalizeSql = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

/**
 * Applies rules R1–R3 to a query given as static parts `S0..Sn` around `n` interpolations.
 * `existingParams` is the number of elements the original parameter array already has.
 */
export function parameterize(
  parts: readonly string[],
  driver: SqlDriver,
  existingParams: number,
): { ok: true; value: SqlTransformation } | { ok: false; reason: SqlRejection } {
  const reject = (reason: SqlRejection) => ({ ok: false as const, reason });
  // ADR-051: one `;` that ends the query separates nothing. It is set aside and put back at the end.
  const rest = [...parts];
  const tail = rest.pop() ?? '';
  const end = /;\s*$/.exec(tail)?.[0] ?? '';
  rest.push(tail.slice(0, tail.length - end.length));
  const all = rest.join(' ');
  if (all.includes(';')) return reject('MULTIPLE_STATEMENTS');
  // Backslash escapes change where a literal ends, depending on the server mode.
  if (all.includes('\\') || all.includes('??')) return reject('UNSUPPORTED_CONTEXT');
  if (!DML.test(rest[0] ?? '')) return reject('UNSUPPORTED_STATEMENT');
  const n = parts.length - 1;
  if (n < 1) return reject('UNSUPPORTED_CONTEXT');

  const params: ExpectedParam[] = [];
  let query = '';
  let state: Lexical = 'code';
  let existing = 0;
  const takeExisting = (marks: number): void => {
    for (let k = 0; k < marks; k++) params.push({ kind: 'existing', index: existing++ });
  };

  for (let i = 0; i < n; i++) {
    let left = rest[i] as string;
    let right = rest[i + 1] as string;
    const before = lex(left, state);
    state = before.state;
    let prefix = '';
    let suffix = '';
    if (state === 'double' || state === 'backtick') return reject('IDENTIFIER_POSITION');
    if (state === 'single') {
      const open = left.lastIndexOf("'");
      const close = right.indexOf("'");
      if (open === -1 || close === -1 || right[close + 1] === "'") {
        return reject('UNSUPPORTED_CONTEXT');
      }
      prefix = left.slice(open + 1);
      suffix = right.slice(0, close);
      const head = left.slice(0, open);
      // R2 wraps the value exactly; R3 allows literal affixes only in a LIKE pattern.
      if ((prefix !== '' || suffix !== '') && !/\blike\s+$/i.test(head)) {
        return reject('UNSUPPORTED_CONTEXT');
      }
      if (prefix.includes("'")) return reject('UNSUPPORTED_CONTEXT');
      left = head;
      right = right.slice(close + 1);
      state = 'code';
    } else {
      if (state !== 'code') return reject('UNSUPPORTED_CONTEXT');
      if (IDENTIFIER_BEFORE.test(left)) return reject('IDENTIFIER_POSITION');
      // R1: `= value`, ending the value.
      if (!/(^|[^<>!=])=\s*$/.test(left) || !/^(\s|\)|,|$)/.test(right)) {
        return reject('UNSUPPORTED_CONTEXT');
      }
    }
    if (driver === 'mysql2') takeExisting(before.marks);
    params.push({ kind: 'expression', index: i, prefix, suffix });
    query += left + (driver === 'pg' ? `$${existingParams + i + 1}` : '?');
    rest[i + 1] = right;
  }
  const last = rest[n] as string;
  const closing = lex(last, state);
  // Inside a comment or a quoted text, that `;` does not end the statement.
  if (end !== '' && closing.state !== 'code') return reject('MULTIPLE_STATEMENTS');
  query += last + end;

  if (driver === 'mysql2') {
    takeExisting(closing.marks);
    if (existing !== existingParams) return reject('UNSUPPORTED_PLACEHOLDERS');
  } else {
    const used = new Set([...all.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    const complete =
      used.size === existingParams && [...used].every((k) => k >= 1 && k <= existingParams);
    if (!complete) return reject('UNSUPPORTED_PLACEHOLDERS');
    params.unshift(
      ...Array.from({ length: existingParams }, (_, index) => ({
        kind: 'existing' as const,
        index,
      })),
    );
  }
  return { ok: true, value: { query: normalizeSql(query), params } };
}
