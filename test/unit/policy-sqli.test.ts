import { describe, expect, it } from 'vitest';
import type { Decision, Finding } from '../../src/domain/index.ts';
import { applyAgentCap } from '../../src/policy/index.ts';

const finding = (id: string, severity: Finding['severity'], filePath: string, startLine: number) =>
  ({ id, severity, location: { filePath, startLine, endLine: startLine } }) as Finding;

const remediate = (findingId: string): Decision =>
  ({ findingId, action: 'remediate', remediatorId: 'sqli-parameterize' }) as Decision;

describe('agent remediation cap', () => {
  it('keeps the most severe, then by path and line, and abstains on the rest', () => {
    const findings = [
      finding('low', 'low', 'a.js', 1),
      finding('b-9', 'high', 'b.js', 9),
      finding('a-7', 'high', 'a.js', 7),
      finding('a-2', 'high', 'a.js', 2),
      finding('critical', 'critical', 'z.js', 1),
    ];
    const out = applyAgentCap(
      findings.map((f) => remediate(f.id)),
      findings,
      3,
    );
    const attempted = out.filter((d) => d.action === 'remediate').map((d) => d.findingId);
    expect(attempted).toEqual(['a-7', 'a-2', 'critical']);
    expect(out.filter((d) => d.action === 'abstain').map((d) => [d.findingId, d.code])).toEqual([
      ['low', 'ABSTAIN_AGENT_CAP_REACHED'],
      ['b-9', 'ABSTAIN_AGENT_CAP_REACHED'],
    ]);
  });
});
