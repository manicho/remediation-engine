import type { Finding, SqliPatternId } from '../../src/domain/index.ts';
import type { SqliCase } from '../quality/sqli-cases.ts';
import { SHA_A } from './records.ts';

/** The finding Opengrep reports for the vulnerable call of a quality case. */
export function findingAt(c: SqliCase, source: string): Finding {
  const offset = source.indexOf(c.call);
  const before = source.slice(0, offset).split('\n');
  const startLine = before.length;
  const form = /^[^(]*\(\s*`/.test(c.call) ? 'template-literal' : 'string-concat';
  const patternId = `sqli.${c.driver}.${form}` as SqliPatternId;
  return {
    id: 'e'.repeat(64),
    category: 'security.sqli',
    severity: 'high',
    source: { analyzerId: 'opengrep', ruleId: `re.${patternId}`, toolVersion: '2.2.0' },
    location: {
      filePath: c.file,
      startLine,
      endLine: startLine + c.call.split('\n').length - 1,
      startColumn: (before.at(-1) as string).length + 1,
    },
    title: 'SQL injection',
    message: 'm',
    evidence: { redacted: false },
    remediable: { patternId },
    deltaStatus: 'new',
    revision: { sha: SHA_A, role: 'head' },
  };
}
