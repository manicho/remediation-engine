import { describe, expect, it } from 'vitest';
import { buildManifest, manifestMismatch } from '../../src/audit/index.ts';
import type { CandidatesArtifact } from '../../src/audit/index.ts';
import type {
  Decision,
  DependencyPlan,
  DependencyRemediation,
  Remediation,
  VerificationResult,
} from '../../src/domain/index.ts';
import type { ToolCommand, ToolResult, ToolRunner } from '../../src/execution/index.ts';
import { applyChainOutcomes, groupSteps } from '../../src/pipeline/dependencies.ts';
import { VersionCatalog, commitMessage, remediationId } from '../../src/remediation/index.ts';
import type { ChainStep } from '../../src/remediation/index.ts';
import { sha256Hex } from '../../src/shared/index.ts';
import { checkScope, judge, pendingDynamicChecks } from '../../src/verification/index.ts';

const plan = (over: Partial<DependencyPlan> = {}): DependencyPlan => ({
  kind: 'dependency',
  packageName: 'lodash',
  lockfilePath: 'package-lock.json',
  projectDir: '',
  from: '4.17.20',
  to: '4.17.21',
  jump: 'patch',
  direct: true,
  style: 'caret',
  advisories: ['GHSA-35jh-r3h4-6jhm'],
  publishedAt: '2021-02-20T00:00:00.000Z',
  ...over,
});

const lockDiff = (resolved: string, path = 'package-lock.json') =>
  `diff --git a/${path} b/${path}\nindex 1..2 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,3 @@\n a\n-  "resolved": "https://registry.npmjs.org/x/-/x-1.tgz",\n+  "resolved": "${resolved}",\n c\n`;
const manifestDiff = (line: string) =>
  `diff --git a/package.json b/package.json\nindex 1..2 100644\n--- a/package.json\n+++ b/package.json\n@@ -1,3 +1,3 @@\n a\n-    "lodash": "^4.17.20",\n+    ${line}\n c\n`;

function rem(diff: string, p = plan()): DependencyRemediation {
  return {
    id: remediationId(p),
    findingIds: ['f1'],
    remediatorId: 'npm-dependency',
    plan: p,
    patch: { unifiedDiff: diff, sha256: sha256Hex(diff), changedFiles: [], changedLines: 2 },
    commitMessage: commitMessage(p),
    verification: [],
    status: 'candidate',
  };
}
const HOSTS = ['registry.npmjs.org'];
const OK_LOCK = lockDiff('https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz');

describe('V2 scope', () => {
  it('passes for the manifest line of the dependency plus the lockfile', () => {
    const r = checkScope(rem(manifestDiff('"lodash": "^4.17.21",') + OK_LOCK), HOSTS);
    expect(r).toMatchObject({ checkId: 'V2', status: 'Passed', mandatory: true });
  });

  it('passes for a lockfile-only patch of a transitive dependency', () => {
    const p = plan({ direct: false, style: 'in-range' });
    expect(checkScope(rem(OK_LOCK, p), HOSTS).status).toBe('Passed');
  });

  it.each([
    [
      'another file',
      OK_LOCK + lockDiff('https://registry.npmjs.org/y.tgz', 'src/evil.js'),
      'OUT_OF_SCOPE_CHANGE',
    ],
    ['another manifest line', manifestDiff('"scripts": "x",') + OK_LOCK, 'OUT_OF_SCOPE_CHANGE'],
    [
      'a different dependency in the manifest',
      manifestDiff('"other": "^1.0.0",') + OK_LOCK,
      'OUT_OF_SCOPE_CHANGE',
    ],
    ['a patch without the lockfile', manifestDiff('"lodash": "^4.17.21",'), 'OUT_OF_SCOPE_CHANGE'],
    [
      'a foreign registry host',
      lockDiff('https://evil.example.com/lodash.tgz'),
      'DISALLOWED_REGISTRY_HOST',
    ],
    [
      'a git dependency',
      lockDiff('git+ssh://git@github.com/x/y.git#abc'),
      'DISALLOWED_REGISTRY_HOST',
    ],
    ['plain http', lockDiff('http://registry.npmjs.org/lodash.tgz'), 'DISALLOWED_REGISTRY_HOST'],
    [
      'a rename',
      `diff --git a/package-lock.json b/package-lock.json\nrename from x\nrename to y\n`,
      'OUT_OF_SCOPE_CHANGE',
    ],
    ['an empty patch', '', 'OUT_OF_SCOPE_CHANGE'],
  ])('fails for %s', (_n, diff, reason) => {
    const r = checkScope(rem(diff), HOSTS);
    expect(r.status).toBe('Failed');
    expect(r.reasonCode).toBe(reason);
  });

  it('a transitive patch may not touch package.json', () => {
    const p = plan({ direct: false, style: 'in-range' });
    expect(checkScope(rem(manifestDiff('"lodash": "^4.17.21",') + OK_LOCK, p), HOSTS).status).toBe(
      'Failed',
    );
  });

  it('works in a subdirectory project', () => {
    const p = plan({ projectDir: 'app', lockfilePath: 'app/package-lock.json' });
    const diff = lockDiff('https://registry.npmjs.org/a.tgz', 'app/package-lock.json');
    expect(checkScope(rem(diff, p), HOSTS).status).toBe('Passed');
    expect(checkScope(rem(OK_LOCK, p), HOSTS).status).toBe('Failed');
  });

  it('allows extra registry hosts only when configured', () => {
    const diff = lockDiff('https://npm.internal.example/lodash.tgz');
    expect(checkScope(rem(diff), HOSTS).status).toBe('Failed');
    expect(checkScope(rem(diff), [...HOSTS, 'npm.internal.example']).status).toBe('Passed');
  });
});

const res = (over: Partial<VerificationResult>): VerificationResult => ({
  checkId: 'V1',
  remediationId: 'r',
  status: 'Passed',
  reasonCode: 'OK',
  mandatory: true,
  evidence: { summary: '', durationMs: 0 },
  executedIn: 'trusted-static',
  ...over,
});

describe('P3 verdict', () => {
  it('keeps a remediation whose mandatory checks all passed', () => {
    expect(judge([res({}), res({ checkId: 'V2' })])).toEqual({});
  });
  it('discards on a failed, a not-run or a new-finding result', () => {
    expect(judge([res({ status: 'Failed', reasonCode: 'FINDING_STILL_PRESENT' })])).toEqual({
      discard: 'DISCARD_VERIFICATION_FAILED',
    });
    expect(judge([res({ status: 'Not Run', reasonCode: 'ANALYZER_FAILED' })])).toEqual({
      discard: 'DISCARD_VERIFICATION_NOT_RUN',
    });
    expect(judge([res({ checkId: 'V7', status: 'Failed', reasonCode: 'NEW_FINDING' })])).toEqual({
      discard: 'DISCARD_NEW_FINDING_INTRODUCED',
    });
  });
  it('non-mandatory results never discard', () => {
    expect(judge([res({}), res({ status: 'Not Run', mandatory: false })])).toEqual({});
  });
  it('declares the dynamic checks as not run until M3', () => {
    const d = pendingDynamicChecks();
    expect(d.map((x) => x.checkId)).toEqual(['V8', 'V9', 'V10']);
    expect(
      d.every((x) => x.status === 'Not Run' && !x.mandatory && x.remediationId === 'combined'),
    ).toBe(true);
  });
});

describe('candidates manifest', () => {
  const verified = (diff: string): Remediation => ({ ...rem(diff), status: 'verified' });
  const artifact = (rs: Remediation[]): CandidatesArtifact => ({
    schemaVersion: '1.0.0',
    headSha: 'a'.repeat(40),
    remediations: rs,
    combinedVerification: [],
    manifest: buildManifest(rs),
  });
  it('accepts an untouched artifact', () => {
    expect(manifestMismatch(artifact([verified(OK_LOCK)]))).toBeNull();
  });
  it('detects an altered patch, manifest or combined hash', () => {
    const a = artifact([verified(OK_LOCK)]);
    const first = a.remediations[0] as Remediation;
    const altered = {
      ...a,
      remediations: [{ ...first, patch: { ...first.patch, unifiedDiff: `${OK_LOCK}+x\n` } }],
    };
    expect(manifestMismatch(altered)).toMatch(/recorded hash/);
    expect(manifestMismatch({ ...a, manifest: { ...a.manifest, patches: {} } })).toMatch(
      /manifest/,
    );
    expect(
      manifestMismatch({ ...a, manifest: { ...a.manifest, combinedPatchSha256: 'f'.repeat(64) } }),
    ).toMatch(/combined/);
  });
  it('discarded patches do not count in the combined hash', () => {
    const d: Remediation = {
      ...rem(OK_LOCK),
      status: 'discarded',
      discardCode: 'DISCARD_VERIFICATION_FAILED',
    };
    expect(buildManifest([d]).combinedPatchSha256).toBe(sha256Hex(''));
  });
});

describe('remediation planning', () => {
  const remedy = (id: string, p: DependencyPlan): Decision => ({
    findingId: id,
    action: 'remediate',
    remediatorId: 'npm-dependency',
    plan: p,
  });
  it('groups findings of the same package and lockfile under the highest target, in stable order', () => {
    const steps = groupSteps([
      remedy('b', plan({ packageName: 'zeta', to: '1.0.1' })),
      remedy('c', plan({ from: '4.17.19', to: '4.17.22' })),
      remedy('a', plan({})),
      { findingId: 'x', action: 'abstain', code: 'ABSTAIN_MAJOR_UPGRADE', detail: '' },
    ]);
    expect(
      steps.map((s) => `${s.plan.packageName}@${s.plan.to}:${s.findingIds.join('+')}`),
    ).toEqual(['lodash@4.17.22:a+c', 'zeta@1.0.1:b']);
  });

  it('turns failed chain steps into abstentions of every finding they covered', () => {
    const steps = groupSteps([remedy('a', plan()), remedy('b', plan({ packageName: 'zeta' }))]);
    const okRem = rem(OK_LOCK, steps[0]?.plan);
    const out = applyChainOutcomes(
      [remedy('a', plan()), remedy('b', plan({ packageName: 'zeta' }))],
      [
        { ok: true, step: steps[0] as ChainStep, remediation: okRem },
        {
          ok: false,
          step: steps[1] as ChainStep,
          code: 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
          detail: 'x',
        },
      ],
    );
    expect(out.candidates).toHaveLength(1);
    expect(out.decisions.map((d) => d.action)).toEqual(['remediate', 'abstain']);
  });

  it('writes a conventional commit subject per dependency', () => {
    expect(commitMessage(plan()).split('\n')[0]).toBe(
      'fix(deps): bump lodash 4.17.20 -> 4.17.21 (GHSA-35jh-r3h4-6jhm)',
    );
    expect(commitMessage(plan({ projectDir: 'app' })).split('\n')[0]).toContain('in app');
    expect(commitMessage(plan({ advisories: ['A', 'B', 'C', 'D'] })).split('\n')[0]).toContain(
      'A, B, C +1 more',
    );
  });
});

describe('VersionCatalog', () => {
  const runner = (replies: Record<string, string>): ToolRunner & { calls: ToolCommand[] } => {
    const calls: ToolCommand[] = [];
    return {
      calls,
      async run(cmd): Promise<ToolResult> {
        calls.push(cmd);
        const key = Object.keys(replies).find((k) => cmd.args.join(' ').includes(k));
        return {
          exitCode: key ? 0 : 1,
          stdout: key ? (replies[key] as string) : '',
          stderr: 'npm error code E404',
          timedOut: false,
          truncated: false,
          durationMs: 1,
        };
      },
    };
  };
  const time = JSON.stringify([
    {
      '4.17.21': '2021-02-20T00:00:00.000Z',
      '4.17.22': '2026-01-01T00:00:00.000Z',
      '4.17.23': '2026-02-01T00:00:00.000Z',
      '5.0.0-beta': '2026-03-01T00:00:00.000Z',
    },
  ]);
  const versions = JSON.stringify([
    { version: '4.17.21' },
    '4.17.22',
    { version: '4.17.23', deprecated: 'use 4.17.24' },
    '5.0.0-beta',
    'not-semver',
  ]);
  const osv = (vulnerableVersions: string[]) =>
    (async (_u: string, init?: RequestInit) => {
      const queries = (JSON.parse(String(init?.body)) as { queries: { version: string }[] })
        .queries;
      return new Response(
        JSON.stringify({
          results: queries.map((q) =>
            vulnerableVersions.includes(q.version) ? { vulns: [{ id: 'GHSA-x' }] } : {},
          ),
        }),
      );
    }) as unknown as typeof fetch;

  it('combines `npm view` and OSV, never asking about prereleases or deprecated releases', async () => {
    const r = runner({ ' time': time, 'version deprecated': versions });
    const asked: string[] = [];
    const fetchImpl = (async (u: string, init?: RequestInit) => {
      asked.push(
        ...(JSON.parse(String(init?.body)) as { queries: { version: string }[] }).queries.map(
          (q) => q.version,
        ),
      );
      return osv(['4.17.21'])(u, init);
    }) as unknown as typeof fetch;
    const out = await new VersionCatalog({ runner: r, neutralDir: '/tmp', fetchImpl }).candidates(
      'lodash',
      '4.17.20',
    );
    expect(asked).toEqual(['4.17.21', '4.17.22']);
    expect(out.map((c) => [c.version, c.vulnerable, c.deprecated])).toEqual([
      ['4.17.21', true, false],
      ['4.17.22', false, false],
      ['4.17.23', true, true],
      ['5.0.0-beta', true, false],
    ]);
    expect(out[0]?.publishedAt).toBe('2021-02-20T00:00:00.000Z');
    expect(r.calls[0]?.args).toEqual(
      expect.arrayContaining(['--ignore-scripts', '--registry=https://registry.npmjs.org/']),
    );
    expect(r.calls.every((c) => c.cwd === '/tmp')).toBe(true);
  });

  it('caches per package and version', async () => {
    const r = runner({ ' time': time, 'version deprecated': versions });
    const cat = new VersionCatalog({ runner: r, neutralDir: '/tmp', fetchImpl: osv([]) });
    await cat.candidates('lodash', '4.17.20');
    await cat.candidates('lodash', '4.17.20');
    expect(r.calls).toHaveLength(2);
  });

  it('fails when the registry or OSV cannot be queried', async () => {
    await expect(
      new VersionCatalog({ runner: runner({}), neutralDir: '/tmp' }).candidates('x', '1.0.0'),
    ).rejects.toThrow(/npm view failed/);
    const r = runner({ ' time': time, 'version deprecated': versions });
    let calls = 0;
    const down = (async () => {
      calls++;
      return new Response('', { status: 503 });
    }) as unknown as typeof fetch;
    await expect(
      new VersionCatalog({
        runner: r,
        neutralDir: '/tmp',
        fetchImpl: down,
        retryDelayMs: 0,
      }).candidates('lodash', '4.17.20'),
    ).rejects.toThrow(/OSV query failed with HTTP 503/);
    expect(calls).toBe(3);
  });

  describe('OSV retries', () => {
    const catalog = (fetchImpl: typeof fetch, retryDelayMs = 0) =>
      new VersionCatalog({
        runner: runner({ ' time': time, 'version deprecated': versions }),
        neutralDir: '/tmp',
        fetchImpl,
        retryDelayMs,
      });
    /** Fails the first `failures` calls with `fail`, then answers like OSV. */
    const flaky = (failures: number, fail: () => Response | never) => {
      const seen: RequestInit[] = [];
      const impl = (async (u: string, init?: RequestInit) => {
        seen.push(init ?? {});
        if (seen.length <= failures) return fail();
        return osv(['4.17.21'])(u, init);
      }) as unknown as typeof fetch;
      return { impl, seen };
    };

    it('retries a network error and uses the answer that follows', async () => {
      const { impl, seen } = flaky(2, () => {
        throw new TypeError('fetch failed');
      });
      const out = await catalog(impl).candidates('lodash', '4.17.20');
      expect(seen).toHaveLength(3);
      expect(out.find((c) => c.version === '4.17.22')?.vulnerable).toBe(false);
      // Every attempt has its own time limit, so a hung request is retried too.
      expect(seen.every((init) => init.signal instanceof AbortSignal)).toBe(true);
    });

    it('retries 429 and 5xx, and gives up after three attempts', async () => {
      const { impl } = flaky(1, () => new Response('', { status: 429 }));
      await expect(catalog(impl).candidates('lodash', '4.17.20')).resolves.toHaveLength(4);
      const { impl: dead, seen } = flaky(9, () => {
        throw new TypeError('fetch failed');
      });
      await expect(catalog(dead).candidates('lodash', '4.17.20')).rejects.toThrow(
        'OSV query failed: fetch failed',
      );
      expect(seen).toHaveLength(3);
    });

    it('does not retry an answer that a retry cannot change', async () => {
      const { impl, seen } = flaky(9, () => new Response('', { status: 400 }));
      await expect(catalog(impl).candidates('lodash', '4.17.20')).rejects.toThrow(/HTTP 400/);
      expect(seen).toHaveLength(1);
    });

    it('waits longer before each retry', async () => {
      const at: number[] = [];
      const { impl } = flaky(2, () => new Response('', { status: 502 }));
      const timed = ((u: string, init?: RequestInit) => {
        at.push(performance.now());
        return impl(u, init);
      }) as unknown as typeof fetch;
      await expect(catalog(timed, 50).candidates('lodash', '4.17.20')).resolves.toHaveLength(4);
      expect(at).toHaveLength(3);
      const [first, second, third] = at as [number, number, number];
      expect(second - first).toBeGreaterThanOrEqual(45);
      expect(third - second).toBeGreaterThanOrEqual(95);
    });
  });
});
