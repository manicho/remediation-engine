import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import type {
  CandidateVersion,
  DependencyFacts,
  EffectiveConfig,
  Finding,
} from '../../src/domain/index.ts';
import { decideDependency } from '../../src/policy/index.ts';
import type { DependencyPlan } from '../../src/domain/index.ts';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const daysAgo = (d: number): string => new Date(NOW - d * 86_400_000).toISOString();

const finding = (severity: Finding['severity'] = 'high'): Finding => ({
  id: 'f'.repeat(64),
  category: 'security.dependency.vulnerable',
  severity,
  source: { analyzerId: 'osv-scanner', ruleId: 'GHSA-aaaa', toolVersion: '2' },
  location: {
    lockfilePath: 'package-lock.json',
    packageName: 'lodash',
    version: '4.17.20',
    direct: true,
  },
  title: 't',
  message: 'm',
  evidence: { redacted: false },
  remediable: null,
  deltaStatus: 'new',
  revision: { sha: 'a'.repeat(40), role: 'head' },
});

type Mutable<T> = { -readonly [K in keyof T]?: T[K] | undefined };

const cand = (version: string, over: Mutable<CandidateVersion> = {}): CandidateVersion =>
  ({
    version,
    publishedAt: daysAgo(400),
    deprecated: false,
    vulnerable: false,
    ...over,
  }) as CandidateVersion;

const facts = (over: Partial<Mutable<DependencyFacts>> = {}): DependencyFacts =>
  ({
    packageName: 'lodash',
    from: '4.17.20',
    lockfilePath: 'package-lock.json',
    projectDir: '',
    lockfileVersion: 3,
    workspaces: false,
    direct: true,
    group: 'dependencies',
    declaredSpec: '^4.17.20',
    advisoryIds: ['GHSA-aaaa'],
    advisoriesWithFix: true,
    candidates: [cand('4.17.21')],
    ...over,
  }) as DependencyFacts;

const config = (over: Partial<EffectiveConfig['dependencies']> = {}): EffectiveConfig => ({
  ...DEFAULT_CONFIG,
  dependencies: { ...DEFAULT_CONFIG.dependencies, ...over },
});

const decide = (f: DependencyFacts, c = config(), sev: Finding['severity'] = 'high') =>
  decideDependency(finding(sev), f, c, NOW);
const code = (d: ReturnType<typeof decide>): string => (d.action === 'abstain' ? d.code : d.action);

describe('P1 dependency policy', () => {
  it('remediates a patch step to the minimal fixing version and keeps the range style', () => {
    const d = decide(facts({ candidates: [cand('4.17.22'), cand('4.17.21'), cand('4.18.0')] }));
    expect(d.action).toBe('remediate');
    if (d.action !== 'remediate') return;
    expect(d.plan).toMatchObject({
      packageName: 'lodash',
      from: '4.17.20',
      to: '4.17.21',
      jump: 'patch',
      direct: true,
      style: 'caret',
      group: 'dependencies',
    });
  });

  it.each([
    ['~1.2.0', 'tilde'],
    ['1.2.0', 'exact'],
    ['>=1.0.0', 'in-range'],
  ])('maps the declared specifier %s to the %s style', (declaredSpec, style) => {
    const d = decide(facts({ declaredSpec }));
    expect(d.action === 'remediate' && (d.plan as DependencyPlan).style).toBe(style);
  });

  it('transitive dependencies move inside their ranges', () => {
    const d = decide(facts({ direct: false, group: undefined, declaredSpec: undefined }));
    expect(d.action === 'remediate' && (d.plan as DependencyPlan).style).toBe('in-range');
  });

  it('skips vulnerable, prerelease and deprecated releases when choosing the target', () => {
    const d = decide(
      facts({
        candidates: [
          cand('4.17.21', { vulnerable: true }),
          cand('4.17.22-rc.1'),
          cand('4.17.23', { deprecated: true }),
          cand('4.17.24'),
        ],
      }),
    );
    expect(d.action === 'remediate' && (d.plan as DependencyPlan).to).toBe('4.17.24');
  });

  it('a major step is never taken', () => {
    expect(code(decide(facts({ candidates: [cand('5.0.0')] })))).toBe('ABSTAIN_MAJOR_UPGRADE');
  });

  it('a minor step in 0.x is a major step', () => {
    const d = decide(facts({ from: '0.2.1', candidates: [cand('0.3.0')] }));
    expect(code(d)).toBe('ABSTAIN_MAJOR_UPGRADE');
    expect(code(decide(facts({ from: '0.2.1', candidates: [cand('0.2.4')] })))).toBe('remediate');
  });

  it('minor steps need a project with tests, and can be disabled', () => {
    const f = facts({ candidates: [cand('4.18.0')] });
    expect(code(decide(f))).toBe('ABSTAIN_MINOR_REQUIRES_TESTS');
    const tested = facts({ candidates: [cand('4.18.0')], hasTestScript: true });
    expect(code(decide(tested))).toBe('remediate');
    expect(code(decide(tested, config({ allowMinor: false })))).toBe('ABSTAIN_MINOR_DISABLED');
    const custom = { ...config(), verification: { testCommand: 'make check', timeoutMinutes: 15 } };
    expect(code(decide(f, custom))).toBe('remediate');
    // A project below the root needs a script of its own: the configured command is not for it.
    expect(code(decide(facts({ ...tested, projectDir: 'app' })))).toBe('remediate');
    for (const c of [config(), custom]) {
      expect(decide(facts({ ...f, projectDir: 'app' }), c)).toMatchObject({
        code: 'ABSTAIN_MINOR_REQUIRES_TESTS',
        detail: expect.stringContaining('the project in app has no test script'),
      });
    }
  });

  it('a release younger than the minimum age is refused', () => {
    const f = facts({ candidates: [cand('4.17.21', { publishedAt: daysAgo(2) })] });
    expect(code(decide(f))).toBe('ABSTAIN_RELEASE_TOO_RECENT');
    expect(code(decide(f, config({ minReleaseAgeDays: 0 })))).toBe('remediate');
    expect(
      code(decide(facts({ candidates: [cand('4.17.21', { publishedAt: daysAgo(3.1) })] }))),
    ).toBe('remediate');
  });

  it("the project's own minimum age applies only when it is stricter (ADR-047)", () => {
    const aged = (days: number, projectMinReleaseAgeDays?: number) =>
      facts({
        candidates: [cand('4.17.21', { publishedAt: daysAgo(days) })],
        projectMinReleaseAgeDays,
      });
    const refused = decide(aged(5, 7));
    expect(code(refused)).toBe('ABSTAIN_RELEASE_TOO_RECENT');
    expect(refused.action === 'abstain' && refused.detail).toContain(
      "less than 7 day(s) ago (min-release-age in the project's .npmrc).",
    );
    expect(code(decide(aged(7, 7)))).toBe('remediate');
    // It never relaxes the configuration, which is then the one to blame.
    const configured = decide(aged(2, 0));
    expect(code(configured)).toBe('ABSTAIN_RELEASE_TOO_RECENT');
    expect(configured.action === 'abstain' && configured.detail).toMatch(
      /less than 3 day\(s\) ago\.$/,
    );
    expect(code(decide(aged(5, 3)))).toBe('remediate');
  });

  it('abstains when no version is eligible or no fix exists', () => {
    expect(code(decide(facts({ candidates: [] })))).toBe('ABSTAIN_NO_ELIGIBLE_VERSION');
    expect(code(decide(facts({ candidates: [], advisoriesWithFix: false })))).toBe(
      'ABSTAIN_NO_FIX_AVAILABLE',
    );
    expect(
      code(
        decide(
          facts({
            candidates: [cand('4.17.21', { vulnerable: true })],
            advisoriesWithFix: false,
          }),
        ),
      ),
    ).toBe('ABSTAIN_NO_FIX_AVAILABLE');
    expect(code(decide(facts({ candidates: [cand('4.17.21', { deprecated: true })] })))).toBe(
      'ABSTAIN_NO_ELIGIBLE_VERSION',
    );
  });

  it('honors the configuration switches', () => {
    expect(code(decide(facts(), config({ remediate: false })))).toBe(
      'ABSTAIN_REMEDIATION_DISABLED',
    );
    expect(code(decide(facts(), config({ minSeverity: 'critical' }), 'high'))).toBe(
      'ABSTAIN_BELOW_SEVERITY_THRESHOLD',
    );
    expect(
      code(decide(facts({ group: 'devDependencies' }), config({ includeDevDependencies: false }))),
    ).toBe('ABSTAIN_DEV_DEPENDENCY_EXCLUDED');
    expect(code(decide(facts({ group: 'devDependencies' })))).toBe('remediate');
  });

  it('abstains on unsupported projects and specifiers', () => {
    expect(code(decide(facts({ lockfileVersion: 1 })))).toBe('ABSTAIN_UNSUPPORTED_LOCKFILE');
    expect(code(decide(facts({ workspaces: true })))).toBe('ABSTAIN_NPM_WORKSPACES_UNSUPPORTED');
    expect(code(decide(facts({ declaredSpec: 'latest' })))).toBe('ABSTAIN_UNSUPPORTED_RANGE');
    expect(code(decide(facts({ declaredSpec: undefined })))).toBe('ABSTAIN_UNSUPPORTED_RANGE');
  });

  it('abstains when the registry or OSV could not be reached', () => {
    expect(code(decide(facts({ lookupError: 'ETIMEDOUT' })))).toBe('ABSTAIN_REGISTRY_UNREACHABLE');
    expect(code(decide(facts({ candidates: [cand('4.17.21', { publishedAt: undefined })] })))).toBe(
      'ABSTAIN_REGISTRY_UNREACHABLE',
    );
  });
});
