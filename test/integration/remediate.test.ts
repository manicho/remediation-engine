import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AnalysisArtifact, CandidatesArtifact } from '../../src/audit/index.ts';
import { sha256Hex } from '../../src/shared/index.ts';
import { ProcessToolRunner, Workspace } from '../../src/execution/index.ts';
import { DependencyRemediator, lockVersions } from '../../src/remediation/index.ts';
import { main } from '../../src/main.ts';
import { createLogger, schemaErrors } from '../../src/shared/index.ts';
import type { BuiltRepo } from '../helpers/repo-builder.ts';
import { buildRepo, npmProject } from '../helpers/repo-builder.ts';
import type { DependencyPlan } from '../../src/domain/index.ts';

const TOOLS_DIR =
  process.env['RE_TOOLS_DIR'] ?? join(homedir(), '.cache', 'remediation-engine', 'tools');

async function run(
  repo: BuiltRepo,
  mode: string,
  extra: Record<string, string> = {},
  now = new Date(),
) {
  return main(repo.env({ INPUT_MODE: mode, RE_TOOLS_DIR: TOOLS_DIR, ...extra }), {
    log: createLogger(() => undefined),
    runner: new ProcessToolRunner(),
    now: () => now,
  });
}

const read = <T>(repo: BuiltRepo, file: string): T =>
  JSON.parse(readFileSync(join(repo.artifactDir, file), 'utf8')) as T;

const abstentions = (a: AnalysisArtifact): Record<string, string> =>
  Object.fromEntries(
    a.decisions.flatMap((d) => {
      const f = a.findings.new.find((x) => x.id === d.findingId);
      const loc = f?.location as { packageName?: string } | undefined;
      return d.action === 'abstain' && loc?.packageName ? [[loc.packageName, d.code]] : [];
    }),
  );

describe('dependency remediation with real npm, OSV and OSV-Scanner', () => {
  it('S2: patch steps become one verified commit each, keeping the declared range style', async () => {
    const repo = buildRepo('dep-vulnerable', {
      headFiles: npmProject({ json5: '^2.2.1', 'ansi-regex': '5.0.0' }, '2022-11-01'),
    });
    expect(await run(repo, 'analyze')).toBe(0);
    const analysis = read<AnalysisArtifact>(repo, 'analysis.json');
    expect(schemaErrors('analysis', analysis)).toEqual([]);
    expect(analysis.hasCandidates).toBe(true);
    const names = (analysis.candidates ?? []).map((r) => (r.plan as DependencyPlan).packageName);
    expect(names).toEqual(['ansi-regex', 'json5']);

    expect(await run(repo, 'verify-static')).toBe(0);
    const out = read<CandidatesArtifact>(repo, 'candidates.json');
    expect(schemaErrors('candidates', out)).toEqual([]);
    expect(out.remediations.map((r) => r.status)).toEqual(['verified', 'verified']);
    for (const r of out.remediations) {
      expect((r.plan as DependencyPlan).jump).toBe('patch');
      expect((r.plan as DependencyPlan).direct).toBe(true);
      expect([...r.patch.changedFiles].sort()).toEqual(['package-lock.json', 'package.json']);
      expect(r.verification.map((v) => `${v.checkId}:${v.status}`)).toEqual([
        'V1:Passed',
        'V2:Passed',
        'V5:Passed',
        'V6:Passed',
        'V7:Passed',
      ]);
      expect(r.patch.results?.['package.json']).toMatch(/^[0-9a-f]{64}$/);
      expect(r.commitMessage).toMatch(/^fix\(deps\): bump (ansi-regex|json5) \S+ -> \S+ \(GHSA-/);
    }
    expect(out.combinedVerification.map((v) => `${v.checkId}:${v.status}`)).toEqual([
      'V8:Not Run',
      'V9:Not Run',
      'V10:Not Run',
    ]);
    // The second patch applies on top of the first (ordered chain), and styles are preserved.
    const diffs = out.remediations.map((r) => r.patch.unifiedDiff).join('\n');
    expect(diffs).toMatch(/\+\s+"json5": "\^2\.2\.\d+"/);
    expect(diffs).toMatch(/\+\s+"ansi-regex": "5\.0\.\d+"/);

    // Publish without a token still writes a valid record that lists the verified fixes.
    expect(await run(repo, 'publish')).toBe(0);
    const record = read<{ remediations: { status: string }[] }>(repo, 'remediation-run.json');
    expect(schemaErrors('remediation-run', record)).toEqual([]);
    expect(record.remediations.map((r) => r.status)).toEqual(['verified', 'verified']);
  });

  it('runs no program a .npmrc or a git dependency names (ADR-027)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 're-trap-'));
    const mark = join(dir, 'executed');
    const trap = join(dir, 'git.sh');
    writeFileSync(trap, `#!/bin/sh\ntouch '${mark}'\nexit 1\n`, { mode: 0o755 });
    const project = npmProject({ 'ansi-regex': '5.0.0' }, '2022-11-01');
    const manifest = JSON.parse(project['package.json']);
    manifest.dependencies.trap = 'git+https://github.com/manicho/does-not-exist.git';
    const npmrc = `git=${trap}\nallow-git=all\nscript-shell=${trap}\nignore-scripts=false\n`;
    const repo = buildRepo('dep-vulnerable', {
      headFiles: { ...project, 'package.json': JSON.stringify(manifest), '.npmrc': npmrc },
    });
    expect(await run(repo, 'analyze')).toBe(0);
    expect(existsSync(mark)).toBe(false);
    const analysis = read<AnalysisArtifact>(repo, 'analysis.json');
    expect(abstentions(analysis)).toHaveProperty('ansi-regex');
  });

  it("a stricter min-release-age in the project's .npmrc applies, a looser one does not (ADR-047)", async () => {
    // json5 2.2.2, its fix, was published on 2022-12-16; the one of ansi-regex, in 2021.
    const project = npmProject({ json5: '^2.2.1', 'ansi-regex': '5.0.0' }, '2022-11-01');
    const analyzeOn = async (day: string, npmrc: string) => {
      const repo = buildRepo('dep-vulnerable', { headFiles: { ...project, '.npmrc': npmrc } });
      expect(await run(repo, 'analyze', {}, new Date(`${day}T12:00:00Z`))).toBe(0);
      const analysis = read<AnalysisArtifact>(repo, 'analysis.json');
      return { repo, own: abstentions(analysis), candidates: analysis.candidates?.length };
    };
    const refused = { json5: 'ABSTAIN_RELEASE_TOO_RECENT' };

    // Five days old: enough for the default configuration, not for the project.
    const strict = await analyzeOn(
      '2022-12-21',
      'min-release-age=7\nmin-release-age-exclude[]=json5\n',
    );
    expect(strict).toMatchObject({ own: refused, candidates: 1 });
    expect(await run(strict.repo, 'verify-static')).toBe(0);
    const out = read<CandidatesArtifact>(strict.repo, 'candidates.json');
    expect(out.remediations.map((r) => r.status)).toEqual(['verified']);
    expect(await analyzeOn('2022-12-21', 'save-exact=true\n')).toMatchObject({
      own: {},
      candidates: 2,
    });

    // Two days old: the project cannot ask for less than the configuration.
    expect(await analyzeOn('2022-12-18', 'min-release-age=0\n')).toMatchObject({
      own: refused,
      candidates: 1,
    });
  });

  it('abstains on major and minor steps with their codes and builds no patch', async () => {
    const repo = buildRepo('dep-vulnerable', {
      headFiles: npmProject({ minimist: '0.0.8', lodash: '4.17.20' }, '2023-01-01'),
    });
    expect(await run(repo, 'analyze')).toBe(0);
    const analysis = read<AnalysisArtifact>(repo, 'analysis.json');
    expect(abstentions(analysis)).toMatchObject({
      minimist: 'ABSTAIN_MAJOR_UPGRADE',
      lodash: 'ABSTAIN_MINOR_REQUIRES_TESTS',
    });
    expect(analysis.hasCandidates).toBe(false);
    expect(analysis.candidates).toEqual([]);
  });

  it('a transitive dependency is fixed inside its declared range, touching only the lockfile', async () => {
    const repo = buildRepo('dep-vulnerable', {
      headFiles: npmProject({ mkdirp: '0.5.5' }, '2022-03-01'),
    });
    expect(await run(repo, 'analyze')).toBe(0);
    expect(await run(repo, 'verify-static')).toBe(0);
    const out = read<CandidatesArtifact>(repo, 'candidates.json');
    const minimist = out.remediations.find(
      (r) => (r.plan as DependencyPlan).packageName === 'minimist',
    );
    expect(minimist).toMatchObject({ status: 'verified' });
    expect((minimist?.plan as DependencyPlan).direct).toBe(false);
    expect(minimist?.patch.changedFiles).toEqual(['package-lock.json']);
    expect(minimist?.verification.every((v) => v.status === 'Passed')).toBe(true);
  });

  it('a transitive fix outside the ranges its parents declare abstains', async () => {
    const repo = buildRepo('dep-vulnerable', {
      headFiles: npmProject({ express: '4.17.1' }, '2020-06-01'),
    });
    expect(await run(repo, 'analyze')).toBe(0);
    const analysis = read<AnalysisArtifact>(repo, 'analysis.json');
    expect(abstentions(analysis)['path-to-regexp']).toBe('ABSTAIN_TRANSITIVE_NOT_RESOLVABLE');
  });

  it('credits a direct update with the vulnerable packages it brings along (ADR-046)', async () => {
    // vue-i18n pins the exact version of its own packages, which share its advisory.
    const repo = buildRepo('dep-vulnerable', {
      headFiles: npmProject({ vue: '~3.5.39', 'vue-i18n': '~11.4.16' }, '2026-11-15'),
    });
    expect(await run(repo, 'analyze')).toBe(0);
    const analysis = read<AnalysisArtifact>(repo, 'analysis.json');
    const own = abstentions(analysis);
    expect(own).toMatchObject({
      '@intlify/core-base': 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
      '@intlify/shared': 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
    });

    expect(await run(repo, 'verify-static')).toBe(0);
    const out = read<CandidatesArtifact>(repo, 'candidates.json');
    expect(schemaErrors('candidates', out)).toEqual([]);
    const fix = out.remediations.find((r) => (r.plan as DependencyPlan).packageName === 'vue-i18n');
    expect(fix?.status).toBe('verified');
    const fixed = analysis.findings.new
      .filter((f) => fix?.findingIds.includes(f.id))
      .map((f) => (f.location as { packageName: string }).packageName);
    expect(fixed).toEqual(
      expect.arrayContaining(['vue-i18n', '@intlify/core-base', '@intlify/shared']),
    );
  });

  it('updates a package that needs another one published seconds after it', async () => {
    // better-auth 1.7.16 needs @better-auth/kysely-adapter 1.7.16, published 21 seconds later.
    const repo = buildRepo('dep-vulnerable', {
      headFiles: npmProject({ 'better-auth': '~1.7.14' }, '2026-11-02'),
    });
    const runner = new ProcessToolRunner();
    const scratch = join(dirname(repo.dir), 'chain');
    const [outcome] = await new DependencyRemediator({
      runner,
      neutralDir: tmpdir(),
      newestReleaseMs: () => Date.now(),
    }).buildChain(new Workspace(repo.dir, runner), scratch, repo.headSha, [
      {
        findingIds: ['f'],
        plan: {
          kind: 'dependency',
          packageName: 'better-auth',
          lockfilePath: 'package-lock.json',
          projectDir: '',
          from: '1.7.14',
          to: '1.7.16',
          jump: 'patch',
          direct: true,
          style: 'tilde',
          advisories: ['GHSA-q747-mqgr-4gh7'],
          publishedAt: '2026-11-03T21:23:56.784Z',
        },
      },
    ]);
    expect(outcome).toMatchObject({ ok: true });
    if (!outcome?.ok) return;
    expect(outcome.remediation.patch.unifiedDiff).toContain('kysely-adapter-1.7.16.tgz');
    expect([
      ...lockVersions(readFileSync(join(repo.dir, 'package-lock.json'), 'utf8'), 'better-auth'),
    ]).not.toContain('1.7.16');
  });

  describe('the version a fix ends up with (ADR-048)', () => {
    /** Runs both jobs; returns what became of the fix of `name` and the abstentions. */
    const fixOf = async (name: string, options: Parameters<typeof buildRepo>[1]) => {
      const repo = buildRepo('dep-vulnerable', options);
      expect(await run(repo, 'analyze')).toBe(0);
      const own = abstentions(read<AnalysisArtifact>(repo, 'analysis.json'));
      expect(await run(repo, 'verify-static')).toBe(0);
      const out = read<CandidatesArtifact>(repo, 'candidates.json');
      expect(schemaErrors('candidates', out)).toEqual([]);
      const fix = out.remediations.find((r) => (r.plan as DependencyPlan).packageName === name);
      return { own, fix, plan: fix?.plan as DependencyPlan | undefined };
    };

    it('is a newer one when the minimal one brings another vulnerability', async () => {
      // vitest 4.1.11 pins @vitest/mocker 4.1.11, which has an advisory that 4.1.10 had not.
      const { fix, plan } = await fixOf('vitest', {
        headFiles: npmProject({ vitest: '4.1.10' }, '2026-08-01'),
      });
      expect(fix).toMatchObject({ status: 'verified' });
      expect(plan?.jump).toBe('patch');
      expect(plan?.to).toMatch(/^4\.1\.(1[2-9]|[2-9]\d)$/);
    });

    it('is the minimal one when it only moves a copy that was already vulnerable', async () => {
      // The copy of glob was there before the pull request. npm updates it too, to a version that
      // still has one of its advisories.
      const before = '2026-08-20';
      const { fix, plan } = await fixOf('brace-expansion', {
        baseFiles: npmProject({ glob: '~10.5.0' }, before),
        headFiles: npmProject({ glob: '~10.5.0', minimatch: '~3.1.5' }, before),
      });
      expect(fix).toMatchObject({ status: 'verified' });
      expect(plan?.from).toBe('1.1.18');
      expect(fix?.patch.unifiedDiff).toMatch(/^\+.*brace-expansion-2\.1\.\d+\.tgz/m);
    });

    it('is the higher one npm chooses over a backport, if the policy allows it', async () => {
      // The minimal fix of express-rate-limit 8.2.1 is 8.2.2, published after 8.3.0.
      const project = (scripts: Record<string, string>) =>
        npmProject({ '@modelcontextprotocol/sdk': '~1.26.0' }, '2026-02-09', { scripts });
      const [tested, untested] = await Promise.all([
        fixOf('express-rate-limit', { headFiles: project({ test: 'node --version' }) }),
        fixOf('express-rate-limit', { headFiles: project({}) }),
      ]);
      expect(tested.fix).toMatchObject({ status: 'verified' });
      expect(tested.plan).toMatchObject({ from: '8.2.1', to: '8.3.0', jump: 'minor' });
      expect(untested.fix).toBeUndefined();
      expect(untested.own['express-rate-limit']).toBe('ABSTAIN_MINOR_REQUIRES_TESTS');
    });
  });

  describe('a vulnerable package that only a direct dependency can move (ADR-049)', () => {
    const after = async (deps: Record<string, string>, before: string, test?: string) => {
      const scripts = test ? { scripts: { test } } : {};
      const repo = buildRepo('dep-vulnerable', { headFiles: npmProject(deps, before, scripts) });
      expect(await run(repo, 'analyze')).toBe(0);
      const analysis = read<AnalysisArtifact>(repo, 'analysis.json');
      expect(schemaErrors('analysis', analysis)).toEqual([]);
      expect(await run(repo, 'verify-static')).toBe(0);
      const out = read<CandidatesArtifact>(repo, 'candidates.json');
      expect(schemaErrors('candidates', out)).toEqual([]);
      const [name] = Object.keys(deps);
      return {
        fix: out.remediations.find((r) => (r.plan as DependencyPlan).packageName === name),
        own: abstentions(analysis),
      };
    };

    it('is fixed by a patch of that dependency, even without tests', async () => {
      // concurrently pins shell-quote exactly; its next patch brings the fixed one.
      const { fix, own } = await after({ concurrently: '9.2.4' }, '2026-11-10');
      expect(own['shell-quote']).toBeUndefined();
      expect(fix).toMatchObject({
        status: 'verified',
        plan: { from: '9.2.4', jump: 'patch', direct: true, updatedFor: 'shell-quote@1.9.0' },
      });
      expect([...(fix?.patch.changedFiles ?? [])].sort()).toEqual([
        'package-lock.json',
        'package.json',
      ]);
      expect(fix?.verification.find((v) => v.checkId === 'V6')?.evidence.summary).toBe(
        'shell-quote@1.9.0 no longer carries the original advisories.',
      );
    });

    it('is fixed by a minor step of it when there are tests, together with others', async () => {
      const deps = { wrangler: '4.119.0' };
      const [tested, untested] = await Promise.all([
        after(deps, '2026-08-20', 'node --version'),
        after(deps, '2026-08-20'),
      ]);
      expect(tested.fix).toMatchObject({ status: 'verified', plan: { jump: 'minor' } });
      // undici and at least one more. New advisories decide how many others stay unresolved.
      expect(tested.fix?.findingIds.length).toBeGreaterThanOrEqual(2);
      expect(untested.fix).toBeUndefined();
      expect(untested.own['undici']).toBe('ABSTAIN_MINOR_REQUIRES_TESTS');
    });
  });

  it('a patch that resolves from a foreign registry is discarded and the survivors are rebuilt', async () => {
    const repo = buildRepo('dep-vulnerable', {
      headFiles: npmProject({ json5: '^2.2.1', 'ansi-regex': '5.0.0' }, '2022-11-01'),
    });
    expect(await run(repo, 'analyze')).toBe(0);
    const path = join(repo.artifactDir, 'analysis.json');
    const analysis = JSON.parse(readFileSync(path, 'utf8')) as AnalysisArtifact;
    const victim = (analysis.candidates ?? [])[0];
    expect((victim?.plan as DependencyPlan).packageName).toBe('ansi-regex');
    // Tamper with the first patch: point one resolved URL at another host.
    const evil = (victim?.patch.unifiedDiff ?? '').replace(
      /^\+(\s*)"resolved": "https:\/\/registry\.npmjs\.org\//m,
      '+$1"resolved": "https://evil.example.com/',
    );
    expect(evil).not.toBe(victim?.patch.unifiedDiff);
    const tampered = {
      ...analysis,
      candidates: (analysis.candidates ?? []).map((r, i) =>
        i === 0 ? { ...r, patch: { ...r.patch, unifiedDiff: evil, sha256: sha256Hex(evil) } } : r,
      ),
    };
    writeFileSync(path, JSON.stringify(tampered));

    expect(await run(repo, 'verify-static')).toBe(0);
    const out = read<CandidatesArtifact>(repo, 'candidates.json');
    const byName = Object.fromEntries(
      out.remediations.map((r) => [(r.plan as DependencyPlan).packageName, r]),
    );
    expect(byName['ansi-regex']).toMatchObject({
      status: 'discarded',
      discardCode: 'DISCARD_VERIFICATION_FAILED',
    });
    expect(byName['ansi-regex']?.verification.find((v) => v.checkId === 'V2')?.reasonCode).toBe(
      'DISALLOWED_REGISTRY_HOST',
    );
    // json5 was built on top of the discarded patch: it was rebuilt on a clean head and verified.
    expect(byName['json5']?.status).toBe('verified');
    expect(byName['json5']?.verification.every((v) => v.status === 'Passed')).toBe(true);
    expect(byName['json5']?.patch.unifiedDiff).not.toMatch(/^[+-].*ansi-regex/m);
  });
});
