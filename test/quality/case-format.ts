/**
 * Plain-text format of the enlarged SQL injection quality set (ADR-034), so that code with quotes,
 * backticks and `${}` needs no escaping. One block per case:
 *
 *   === <id>
 *   kind: literal | intermediate | multi-query | helper | typescript | injection | decline
 *   driver: pg | mysql2
 *   file: case.js | case.ts
 *   expected: proposed | declined
 *   --- prelude          (optional: top-of-file lines after the driver import, e.g. requires)
 *   --- code             (the function)
 *   --- call             (the flagged call, exactly as written in the code)
 *   --- fixed            (one correct rewrite of the call; only when `expected: proposed`)
 *
 * The reserved part uses the same format and lives in a separate private repository (D4).
 */
import type { SqliCase } from './sqli-cases.ts';

/** What the case was written to exercise, one of the seven case types of plan item C1. */
export const CASE_KINDS = [
  'literal',
  'intermediate',
  'multi-query',
  'helper',
  'typescript',
  'injection',
  'decline',
] as const;
export type CaseKind = (typeof CASE_KINDS)[number];

export interface ExtendedCase extends SqliCase {
  readonly kind: CaseKind;
}

const SECTIONS = ['prelude', 'code', 'call', 'fixed'] as const;

export function parseCases(text: string): ExtendedCase[] {
  const blocks = text.split(/^=== /m).slice(1);
  return blocks.map((block) => {
    const [head = '', ...rest] = block.split(/^--- /m);
    const [idLine = '', ...fieldLines] = head.split('\n');
    const id = idLine.trim();
    const fields = new Map(
      fieldLines
        .filter((l) => l.trim() !== '')
        .map((l) => {
          const i = l.indexOf(':');
          return [l.slice(0, i).trim(), l.slice(i + 1).trim()] as const;
        }),
    );
    const sections = new Map<string, string>();
    for (const part of rest) {
      const nl = part.indexOf('\n');
      const name = part.slice(0, nl).trim();
      if (!(SECTIONS as readonly string[]).includes(name)) {
        throw new Error(`${id}: unknown section "${name}"`);
      }
      sections.set(name, part.slice(nl + 1).replace(/\n+$/, ''));
    }
    const kind = fields.get('kind') as CaseKind;
    const driver = fields.get('driver') as SqliCase['driver'];
    const file = fields.get('file') as SqliCase['file'];
    const expected = fields.get('expected') as SqliCase['expected'];
    const code = sections.get('code');
    const call = sections.get('call');
    const fixed = sections.get('fixed');
    const prelude = sections.get('prelude');
    if (!CASE_KINDS.includes(kind)) throw new Error(`${id}: bad kind`);
    if (driver !== 'pg' && driver !== 'mysql2') throw new Error(`${id}: bad driver`);
    if (file !== 'case.js' && file !== 'case.ts') throw new Error(`${id}: bad file`);
    if (expected !== 'proposed' && expected !== 'declined') throw new Error(`${id}: bad expected`);
    if (!code || !call || !code.includes(call)) throw new Error(`${id}: call not in code`);
    if ((expected === 'proposed') !== (fixed !== undefined)) {
      throw new Error(`${id}: "fixed" goes with expected: proposed, and only with it`);
    }
    return {
      id,
      kind,
      driver,
      file,
      expected,
      code,
      call,
      ...(fixed === undefined ? {} : { fixed }),
      ...(prelude ? { prelude } : {}),
    };
  });
}
