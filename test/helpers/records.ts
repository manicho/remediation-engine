import type { AnalysisArtifact } from '../../src/audit/index.ts';
import type { Finding } from '../../src/domain/index.ts';

export const SHA_A = 'a'.repeat(40);
export const SHA_B = 'b'.repeat(40);
export const SHA_C = 'c'.repeat(40);

export const xssFinding: Finding = {
  id: '1'.repeat(64),
  category: 'security.xss',
  severity: 'high',
  source: { analyzerId: 'opengrep', ruleId: 're.xss.dom-sink', toolVersion: '2.2.0' },
  location: { filePath: 'src/view.ts', startLine: 12, endLine: 12 },
  title: 'Cross-site scripting (XSS)',
  message: 'm',
  evidence: { snippet: 'el.innerHTML = x', redacted: false },
  remediable: null,
  deltaStatus: 'new',
  revision: { sha: SHA_A, role: 'head' },
};

export const secretFinding: Finding = {
  id: '2'.repeat(64),
  category: 'security.secret',
  severity: 'high',
  source: { analyzerId: 'gitleaks', ruleId: 'generic-api-key', toolVersion: '8.30.1' },
  location: { filePath: 'src/conf.js', startLine: 1, endLine: 1 },
  title: 'Exposed secret',
  message: 'A possible secret was committed.',
  evidence: { redacted: true },
  remediable: null,
  deltaStatus: 'new',
  revision: { sha: SHA_A, role: 'head' },
};

export function analysis(over: Partial<AnalysisArtifact> = {}): AnalysisArtifact {
  return {
    schemaVersion: '1.0.0',
    engine: { version: '0.0.0' },
    run: {
      id: '42',
      attempt: 1,
      url: 'https://github.com/o/r/actions/runs/42',
      startedAt: '2026-12-18T00:00:00.000Z',
      finishedAt: '2026-12-18T00:01:00.000Z',
    },
    repository: 'o/r',
    pullRequest: {
      number: 7,
      headRef: 'feature',
      headSha: SHA_A,
      baseRef: 'main',
      baseSha: SHA_B,
      mergeBaseSha: SHA_C,
      author: 'alice',
      origin: 'same-repo',
    },
    mode: 'FULL',
    config: { status: 'default', sourceSha: SHA_B, effectiveHash: `sha256:${'d'.repeat(64)}` },
    analyzers: [
      { id: 'opengrep', version: '2.2.0', status: 'completed', durationMs: 1500, note: 'head' },
    ],
    findings: { new: [], preexistingSummary: { count: 0, byCategory: {} } },
    decisions: [],
    errors: [],
    ...over,
  };
}

/** Built at runtime so that no credential-looking literal sits in the repository. */
export const FAKE_TOKEN = ['tok', 'abcdef', '123'].join('-');
