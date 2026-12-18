import { describe, expect, it } from 'vitest';
import {
  codeFingerprint,
  compareSeverity,
  dependencyFingerprint,
  isCategory,
  isRunMode,
  isSeverity,
  normalizeSnippet,
  pullRequestOrigin,
  secretFingerprint,
} from '../../src/domain/index.ts';

describe('fingerprints', () => {
  const base = { ruleId: 'r', filePath: 'a.ts', snippet: 'x  =  1; // note', occurrenceIndex: 0 };

  it('ignore formatting and comments but not content', () => {
    expect(codeFingerprint(base)).toBe(codeFingerprint({ ...base, snippet: 'x = 1;' }));
    expect(codeFingerprint(base)).toBe(codeFingerprint({ ...base, snippet: 'x =\n 1; /* c */' }));
    expect(codeFingerprint(base)).not.toBe(codeFingerprint({ ...base, snippet: 'x = 2;' }));
  });

  it('differ per file, rule and occurrence', () => {
    const f = codeFingerprint(base);
    expect(f).not.toBe(codeFingerprint({ ...base, filePath: 'b.ts' }));
    expect(f).not.toBe(codeFingerprint({ ...base, ruleId: 'q' }));
    expect(f).not.toBe(codeFingerprint({ ...base, occurrenceIndex: 1 }));
  });

  it('dependency fingerprint ignores advisory order', () => {
    const d = { lockfilePath: 'package-lock.json', packageName: 'x', version: '1.0.0' };
    expect(dependencyFingerprint({ ...d, advisoryIds: ['B', 'A'] })).toBe(
      dependencyFingerprint({ ...d, advisoryIds: ['A', 'B'] }),
    );
    expect(dependencyFingerprint({ ...d, advisoryIds: ['A'] })).not.toBe(
      dependencyFingerprint({ ...d, version: '1.0.1', advisoryIds: ['A'] }),
    );
  });

  it('secret fingerprint depends on commit and location', () => {
    const s = { ruleId: 'k', filePath: 'a', commitSha: 'c1', locationKey: '1:1-1:9' };
    expect(secretFingerprint(s)).toBe(secretFingerprint({ ...s }));
    expect(secretFingerprint(s)).not.toBe(secretFingerprint({ ...s, commitSha: 'c2' }));
  });

  it('normalizeSnippet keeps URLs inside strings', () => {
    expect(normalizeSnippet("fetch('http://a.b/c') // trailing")).toBe("fetch('http://a.b/c')");
  });
});

describe('domain helpers', () => {
  it('compares severities', () => {
    expect(compareSeverity('critical', 'low')).toBeGreaterThan(0);
    expect(compareSeverity('low', 'low')).toBe(0);
    expect(isSeverity('high')).toBe(true);
    expect(isSeverity('nope')).toBe(false);
    expect(isCategory('security.sqli')).toBe(true);
    expect(isCategory('quality.x')).toBe(false);
    expect(isRunMode('analyze')).toBe(true);
    expect(isRunMode('x')).toBe(false);
  });

  it('detects forks case-insensitively', () => {
    const pr = {
      repository: 'Owner/Repo',
      headRepository: 'owner/repo',
    } as Parameters<typeof pullRequestOrigin>[0];
    expect(pullRequestOrigin(pr)).toBe('same-repo');
    expect(pullRequestOrigin({ ...pr, headRepository: 'other/repo' })).toBe('fork');
  });
});
