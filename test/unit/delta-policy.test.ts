import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import { computeDelta, packageKey, summarizePreexisting } from '../../src/delta/index.ts';
import type { Finding, PullRequestContext } from '../../src/domain/index.ts';
import { decideExecutionMode, decideFindings } from '../../src/policy/index.ts';

const finding = (id: string, over: Partial<Finding> = {}): Finding => ({
  id: id.padEnd(64, '0'),
  category: 'security.xss',
  severity: 'high',
  source: { analyzerId: 'opengrep', ruleId: 'r', toolVersion: '1' },
  location: { filePath: 'a.ts', startLine: 1, endLine: 1 },
  title: 't',
  message: 'm',
  evidence: { redacted: false },
  remediable: null,
  deltaStatus: 'new',
  revision: { sha: 'a'.repeat(40), role: 'head' },
  ...over,
});

const dep = (id: string, name: string, version: string): Finding =>
  finding(id, {
    category: 'security.dependency.vulnerable',
    location: { lockfilePath: 'package-lock.json', packageName: name, version, direct: true },
  });

describe('delta', () => {
  it('classifies by fingerprint and excludes pre-existing debt', () => {
    const debt = finding('a');
    const added = finding('b');
    const fixed = finding('c');
    const r = computeDelta([debt, fixed], [debt, added]);
    expect(r.new.map((f) => f.id)).toEqual([added.id]);
    expect(r.preexisting.map((f) => f.id)).toEqual([debt.id]);
    expect(r.resolved.map((f) => f.id)).toEqual([fixed.id]);
    expect(r.new[0]?.deltaStatus).toBe('new');
    expect(r.preexisting[0]?.deltaStatus).toBe('preexisting');
  });

  it('is empty when nothing changed', () => {
    const f = finding('a');
    expect(computeDelta([f], [f]).new).toEqual([]);
  });

  it('dependency findings need the package to be added or changed by the PR', () => {
    const touched = dep('d1', 'lodash', '4.17.20');
    const untouched = dep('d2', 'minimist', '0.0.8');
    const changed = new Set([packageKey('package-lock.json', 'lodash', '4.17.20')]);
    const r = computeDelta([], [touched, untouched], { changedPackages: changed });
    expect(r.new.map((f) => f.id)).toEqual([touched.id]);
    expect(r.preexisting.map((f) => f.id)).toEqual([untouched.id]);
  });

  it('summarizes pre-existing findings by category', () => {
    const s = summarizePreexisting([finding('a'), finding('b'), dep('c', 'x', '1')]);
    expect(s).toEqual({
      count: 3,
      byCategory: { 'security.xss': 2, 'security.dependency.vulnerable': 1 },
    });
  });
});

const pr = (over: Partial<PullRequestContext> = {}): PullRequestContext => ({
  repository: 'o/r',
  number: 1,
  headSha: 'a'.repeat(40),
  headRef: 'feature',
  baseSha: 'b'.repeat(40),
  baseRef: 'main',
  author: 'alice',
  labels: [],
  draft: false,
  headRepository: 'o/r',
  ...over,
});
const bots = ['dependabot[bot]', 'renovate[bot]'];
const mode = (p: PullRequestContext, configValid = true) =>
  decideExecutionMode({ pullRequest: p, dependencyBotAuthors: bots, configValid });

describe('execution mode', () => {
  it('FULL for a same-repo PR with valid config', () => {
    expect(mode(pr())).toEqual({ mode: 'FULL' });
  });
  it.each([
    ['draft', pr({ draft: true }), 'SKIP', 'SKIP_DRAFT'],
    ['skip label', pr({ labels: ['remediation-engine:skip'] }), 'SKIP', 'SKIP_LABEL'],
    [
      'remediation branch',
      pr({ headRef: 'remediation-engine/pr-4' }),
      'SKIP',
      'SKIP_REMEDIATION_BRANCH',
    ],
    ['fork', pr({ headRepository: 'x/r' }), 'DETECT_ONLY', 'DETECT_ONLY_FORK'],
    ['dependabot', pr({ author: 'dependabot[bot]' }), 'DETECT_ONLY', 'DETECT_ONLY_DEPENDENCY_BOT'],
    [
      'renovate (case-insensitive)',
      pr({ author: 'Renovate[bot]' }),
      'DETECT_ONLY',
      'DETECT_ONLY_DEPENDENCY_BOT',
    ],
  ])('%s', (_n, p, m, reason) => {
    expect(mode(p)).toEqual({ mode: m, reason });
  });

  it('invalid config fails closed to detection only', () => {
    expect(mode(pr(), false)).toEqual({
      mode: 'DETECT_ONLY',
      reason: 'DETECT_ONLY_CONFIG_INVALID',
    });
  });

  it('SKIP wins over DETECT_ONLY, fork wins over bot and config', () => {
    expect(mode(pr({ draft: true, headRepository: 'x/r' })).mode).toBe('SKIP');
    expect(mode(pr({ headRepository: 'x/r', author: 'dependabot[bot]' }), false).reason).toBe(
      'DETECT_ONLY_FORK',
    );
  });
});

describe('decisions (M1: detection only)', () => {
  it('abstains on every finding with the mode reason or the category code', () => {
    const f = [finding('a'), finding('b')];
    const forked = decideFindings(f, { mode: 'DETECT_ONLY', reason: 'DETECT_ONLY_FORK' });
    expect(forked.every((d) => d.action === 'abstain' && d.code === 'DETECT_ONLY_FORK')).toBe(true);
    const full = decideFindings(f, { mode: 'FULL' });
    expect(full.map((d) => (d.action === 'abstain' ? d.code : d.action))).toEqual([
      'DETECT_ONLY_CATEGORY',
      'DETECT_ONLY_CATEGORY',
    ]);
    expect(full.map((d) => d.findingId)).toEqual(f.map((x) => x.id));
    expect(DEFAULT_CONFIG.version).toBe(1);
  });
});
