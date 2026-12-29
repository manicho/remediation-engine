import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

/**
 * Security test of the workflows (docs §23): permissions per job, persisted credentials, secrets,
 * `pull_request_target`, pinned actions and script injection.
 */
const DIR = join(import.meta.dirname, '../../.github/workflows');

interface Step {
  uses?: string;
  run?: string;
  name?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}
interface Job {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string> | string;
  steps?: Step[];
  outputs?: Record<string, string>;
  uses?: string;
  secrets?: unknown;
  env?: Record<string, unknown>;
  'timeout-minutes'?: number;
}
interface Workflow {
  on: unknown;
  permissions?: Record<string, string> | string;
  jobs: Record<string, Job>;
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.yml'));
const raw = (f: string): string => readFileSync(join(DIR, f), 'utf8');
const load = (f: string): Workflow => parse(raw(f)) as Workflow;
const usesOf = (w: Workflow): string[] =>
  Object.values(w.jobs).flatMap((j) =>
    [j.uses, ...(j.steps ?? []).map((s) => s.uses)].filter((u): u is string => !!u),
  );

/** Jobs that may hold a write-capable token (they never execute pull request code). */
const WRITERS: Record<string, Record<string, string>> = {
  publish: { contents: 'write', 'pull-requests': 'write' },
  cleanup: { contents: 'write', 'pull-requests': 'write' },
};
/** Jobs that may read repository secrets. */
const SECRET_READERS = ['propose', 'publish', 'cleanup'];

describe('every workflow', () => {
  it('has workflows to check', () => {
    expect(files).toContain('remediation.yml');
    expect(files).toContain('ci.yml');
  });

  it.each(files)('%s never uses pull_request_target', (f) => {
    expect(raw(f)).not.toMatch(/pull_request_target/);
  });

  it.each(files)('%s pins every third-party action by commit SHA', (f) => {
    for (const u of usesOf(load(f))) {
      if (u.startsWith('./')) continue;
      expect(u, u).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
    }
  });

  it.each(files)(
    '%s never grants permissions beyond contents/pull-requests (id-token: only to attest a release)',
    (f) => {
      const w = load(f);
      const all = [
        w.permissions,
        ...Object.entries(w.jobs)
          .filter(([name]) => !(f === 'release.yml' && name === 'attest'))
          .map(([, j]) => j.permissions),
      ];
      for (const p of all) {
        if (typeof p !== 'object' || p === null) continue;
        for (const key of Object.keys(p)) {
          expect([
            'contents',
            'pull-requests',
            'issues',
            'actions',
            'checks',
            'statuses',
          ]).toContain(key);
          expect(key).not.toBe('workflows');
        }
        expect(p['actions']).not.toBe('write');
      }
    },
  );

  it.each(files)('%s checks out with persist-credentials: false', (f) => {
    for (const job of Object.values(load(f).jobs)) {
      for (const step of job.steps ?? []) {
        if (step.uses?.startsWith('actions/checkout@')) {
          expect(step.with?.['persist-credentials']).toBe(false);
        }
      }
    }
  });

  it.each(files)('%s does not interpolate untrusted event data inside run scripts', (f) => {
    for (const job of Object.values(load(f).jobs)) {
      for (const step of job.steps ?? []) {
        const script = step.run ?? '';
        expect(script).not.toMatch(
          /\$\{\{\s*github\.(event\.(pull_request|issue|comment|head_commit|review)[^}]*\.(title|body|ref|label|name|email|message)|head_ref)/,
        );
      }
    }
  });

  it.each(files)('%s sets a timeout on every job', (f) => {
    for (const [name, job] of Object.entries(load(f).jobs)) {
      if (job.uses) continue;
      expect(job['timeout-minutes'], `${f}:${name}`).toBeGreaterThan(0);
    }
  });
});

describe('remediation.yml (the product)', () => {
  const wf = load('remediation.yml');

  it('is a reusable workflow with no default permissions', () => {
    expect(Object.keys(wf.on as object)).toEqual(['workflow_call']);
    expect(wf.permissions).toEqual({});
  });

  it('declares permissions explicitly on every job', () => {
    for (const [name, job] of Object.entries(wf.jobs)) {
      expect(typeof job.permissions, name).toBe('object');
    }
  });

  it('analyze reads only: no write permission, no token passed to the engine', () => {
    const job = wf.jobs['analyze'];
    expect(job?.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    const text = JSON.stringify(job);
    expect(text).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/GITHUB_TOKEN/);
    expect(text).not.toMatch(/github\.token/);
  });

  it('only publish and cleanup may write, with exactly the §10.3 permissions', () => {
    for (const [name, job] of Object.entries(wf.jobs)) {
      const perms = job.permissions as Record<string, string>;
      const writes = Object.entries(perms).filter(([, v]) => v === 'write');
      if (name in WRITERS) expect(perms, name).toEqual(WRITERS[name]);
      else expect(writes, `${name} must not write`).toEqual([]);
    }
  });

  it('secrets are referenced only by jobs that may read them', () => {
    for (const [name, job] of Object.entries(wf.jobs)) {
      if (SECRET_READERS.includes(name)) continue;
      expect(JSON.stringify(job), name).not.toMatch(/secrets\./);
    }
  });

  describe('propose, the only job that holds the API key', () => {
    const job = wf.jobs['propose'];
    const steps = job?.steps ?? [];

    it('has no token permissions and never checks out the pull request', () => {
      expect(job?.permissions).toEqual({});
      expect(steps.some((s) => s.with?.['path'] === 'target')).toBe(false);
      expect(JSON.stringify(job)).not.toMatch(/github\.token|GITHUB_TOKEN|pull_request\.head/);
      expect(steps.every((s) => s.run === undefined)).toBe(true);
    });

    it('receives the key in the engine step only, and no other job sees it', () => {
      const holders = Object.entries(wf.jobs).flatMap(([name, j]) =>
        (j.steps ?? [])
          .filter((s) => /anthropic/i.test(JSON.stringify(s)))
          .map((s) => `${name}:${String(s.uses)}`),
      );
      expect(holders).toEqual(['propose:./engine']);
    });

    it('is optional: callers without a key still get the rest of the pipeline', () => {
      const call = (wf.on as { workflow_call: { secrets: Record<string, { required: boolean }> } })
        .workflow_call;
      expect(call.secrets['anthropic-api-key']?.required).toBe(false);
      for (const name of ['verify-static', 'verify-dynamic', 'publish']) {
        expect(wf.jobs[name]?.if, name).toContain('!cancelled()');
      }
    });
  });

  it('verify-static reads only and never sees a token or a secret', () => {
    const job = wf.jobs['verify-static'];
    expect(job?.permissions).toEqual({ contents: 'read' });
    expect(JSON.stringify(job)).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN/);
    const setup = (job?.steps ?? []).find((s) => s.uses?.startsWith('actions/setup-node@'));
    expect(setup?.with?.['node-version']).toBe(24);
  });

  it('publish runs when verify jobs are skipped or dynamic fails, never on a failed verify-static', () => {
    const cond = wf.jobs['publish']?.if ?? '';
    expect(cond).toContain('!cancelled()');
    expect(cond).toContain("needs.verify-static.result != 'failure'");
    expect(cond).not.toContain('verify-dynamic');
    expect(wf.jobs['publish']?.needs).toEqual([
      'analyze',
      'propose',
      'verify-static',
      'verify-dynamic',
    ]);
  });

  it('cleanup runs only on close, for same-repository pull requests, in its own concurrency group', () => {
    const job = wf.jobs['cleanup'] as Job & { concurrency?: { group: string } };
    expect(job.if).toContain("github.event.action == 'closed'");
    expect(job.if).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(job.concurrency?.group).toMatch(/^remediation-engine-cleanup-/);
  });

  it('cleanup uploads the outcome as before, and the state of the merged fixes apart', () => {
    const uploads = (wf.jobs['cleanup']?.steps ?? [])
      .filter((s) => s.uses?.startsWith('actions/upload-artifact@'))
      .map((s) => s.with);
    const run = '${{ github.run_id }}-${{ github.run_attempt }}';
    const dir = '${{ runner.temp }}/remediation-engine';
    expect(uploads).toEqual([
      {
        name: `remediation-engine-outcome-${run}`,
        path: `${dir}/remediation-outcome.json`,
        'if-no-files-found': 'ignore',
      },
      {
        name: `remediation-engine-fix-states-${run}`,
        path: `${dir}/remediation-fix-states.json`,
        'if-no-files-found': 'ignore',
      },
    ]);
    // It reads the pull request through the API: nothing of it is checked out, installed or run.
    const steps = wf.jobs['cleanup']?.steps ?? [];
    expect(steps.every((s) => s.run === undefined)).toBe(true);
    expect(steps.filter((s) => s.uses?.startsWith('actions/checkout@'))).toHaveLength(1);
  });

  describe('verify-dynamic, the only job that executes pull request code', () => {
    const job = wf.jobs['verify-dynamic'];
    const steps = job?.steps ?? [];

    it('has no secrets, no token and no write access', () => {
      expect(job?.permissions).toEqual({ contents: 'read' });
      expect(JSON.stringify(job)).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN/);
      expect(job?.env).toBeUndefined();
      for (const step of steps) {
        expect(Object.keys(step.env ?? {}).filter((k) => !k.startsWith('RE_'))).toEqual([]);
        expect(step.with?.['token']).toBeUndefined();
      }
    });

    it('caches nothing and never persists credentials', () => {
      const uses = steps.map((s) => s.uses ?? '');
      expect(uses.some((u) => u.startsWith('actions/cache'))).toBe(false);
      const setup = steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
      expect(setup?.with?.['package-manager-cache']).toBe(false);
      expect(setup?.with?.['cache']).toBeUndefined();
    });

    it('takes the Node.js version from the job that chose it, and runs no script of its own', () => {
      const file = 'needs.verify-static.outputs.node-version-file';
      expect(wf.jobs['verify-static']?.outputs?.['node-version-file']).toBe(
        '${{ steps.engine.outputs.node-version-file }}',
      );
      const setup = steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
      expect(setup?.with).toEqual({
        'node-version-file': `\${{ ${file} && format('target/{0}', ${file}) || '' }}`,
        'node-version': `\${{ ${file} == '' && 'lts/*' || '' }}`,
        'package-manager-cache': false,
      });
      expect(steps.every((s) => s.run === undefined)).toBe(true);
    });

    it('uploads only the dynamic results and runs only with something verified', () => {
      const uploads = steps.filter((s) => s.uses?.startsWith('actions/upload-artifact@'));
      expect(uploads).toHaveLength(1);
      expect(uploads[0]?.with?.['path']).toMatch(/\/dynamic-results\.json$/);
      expect(job?.if).toContain("needs.verify-static.outputs.verified-count != '0'");
    });
  });

  it('no job restores a cache that pull request code could have written', () => {
    for (const job of Object.values(wf.jobs)) {
      for (const step of job.steps ?? []) expect(step.uses ?? '').not.toMatch(/^actions\/cache/);
    }
  });

  it('pins trusted artifacts by job outputs and keeps untrusted results apart', () => {
    const engine = (name: string) =>
      (wf.jobs[name]?.steps ?? []).find((s) => s.uses === './engine');
    const analysis = '${{ needs.analyze.outputs.analysis-sha256 }}';
    const candidates = '${{ needs.verify-static.outputs.candidates-sha256 }}';
    expect(engine('verify-static')?.env?.['RE_ANALYSIS_SHA256']).toBe(analysis);
    const proposals = '${{ needs.propose.outputs.proposals-sha256 }}';
    expect(engine('propose')?.env?.['RE_ANALYSIS_SHA256']).toBe(analysis);
    for (const name of ['verify-static', 'publish']) {
      expect(engine(name)?.env?.['RE_PROPOSALS_SHA256']).toBe(proposals);
    }
    for (const name of ['verify-dynamic', 'publish']) {
      expect(engine(name)?.env?.['RE_ANALYSIS_SHA256']).toBe(analysis);
      expect(engine(name)?.env?.['RE_CANDIDATES_SHA256']).toBe(candidates);
    }
    const download = (wf.jobs['publish']?.steps ?? []).find((s) =>
      String(s.with?.['name']).startsWith('remediation-engine-dynamic-'),
    );
    expect(download?.with?.['path']).toBe(engine('publish')?.with?.['dynamic-dir']);
    expect(download?.with?.['path']).not.toBe(engine('publish')?.with?.['artifact-dir']);
  });

  it('reads every artifact from the attempt that wrote it, so failed jobs can be re-run (ADR-048)', () => {
    const own = '${{ github.run_attempt }}';
    const after = (job: string) => `\${{ needs.${job}.outputs.attempt }}`;
    const names = (action: string) =>
      Object.entries(wf.jobs).flatMap(([job, j]) =>
        (j.steps ?? [])
          .filter((s) => s.uses?.startsWith(`actions/${action}-artifact@`))
          .map((step) => ({ job, step, name: String(step.with?.['name']) })),
      );
    const written = new Map<string, string>();
    for (const { job, step, name } of names('upload')) {
      const [, kind = '', attempt] =
        /^remediation-engine-([a-z-]+)-\${{ github\.run_id }}-(.+)$/.exec(name) ?? [];
      // The job that runs the pull request's code is not trusted to say its attempt.
      const trusted = job !== 'verify-dynamic';
      expect(attempt, name).toBe(trusted ? own : after('verify-static'));
      expect(step.with?.['overwrite'], name).toBe(trusted ? undefined : true);
      written.set(kind, trusted ? after(job) : after('verify-static'));
    }
    const read = names('download');
    expect(read).toHaveLength(9);
    for (const { name } of read) {
      const [, kind = '', attempt] =
        /^remediation-engine-([a-z-]+)-\${{ github\.run_id }}-(.+)$/.exec(name) ?? [];
      expect(attempt, name).toBe(written.get(kind));
      expect(attempt, name).toBeDefined();
    }
    for (const job of ['analyze', 'propose', 'verify-static']) {
      expect(wf.jobs[job]?.outputs?.['attempt'], job).toBe(own);
    }
    expect(wf.jobs['verify-dynamic']?.outputs).toBeUndefined();
  });

  it('fetches the engine at the workflow commit and runs it as a local action (R-14)', () => {
    for (const [name, job] of Object.entries(wf.jobs)) {
      const engineCheckout = (job.steps ?? []).find((s) => s.with?.['path'] === 'engine');
      expect(engineCheckout?.with?.['repository'], name).toBe('${{ job.workflow_repository }}');
      expect(engineCheckout?.with?.['ref'], name).toBe('${{ job.workflow_sha }}');
      expect(
        (job.steps ?? []).some((s) => s.uses === './engine'),
        name,
      ).toBe(true);
    }
  });

  it('pins the npm of the trusted jobs that run it, before the engine (ADR-027)', () => {
    for (const name of ['analyze', 'verify-static']) {
      const steps = wf.jobs[name]?.steps ?? [];
      const setup = steps.findIndex((s) => s.uses?.startsWith('actions/setup-node@'));
      expect(steps[setup]?.with?.['node-version'], name).toBe(24);
      expect(setup, name).toBeLessThan(steps.findIndex((s) => s.uses === './engine'));
    }
  });

  it('checks out the pull request head by SHA, never by branch name', () => {
    const checkout = (wf.jobs['analyze']?.steps ?? []).find((s) => s.with?.['path'] === 'target');
    expect(checkout?.with?.['ref']).toBe('${{ github.event.pull_request.head.sha }}');
    expect(checkout?.with?.['fetch-depth']).toBe(0);
  });

  it('hands the key of the App only to the action that makes its token, in publish and cleanup', () => {
    for (const [name, job] of Object.entries(wf.jobs)) {
      const holders = (job.steps ?? []).filter((s) => JSON.stringify(s).includes('secrets.app-'));
      expect(holders.length, name).toBe(name in WRITERS ? 1 : 0);
      for (const step of holders) {
        expect(step.uses).toMatch(/^actions\/create-github-app-token@/);
        expect(step.with).toEqual({
          'client-id': '${{ secrets.app-id }}',
          'private-key': '${{ secrets.app-private-key }}',
          'permission-contents': 'write',
          'permission-pull-requests': 'write',
        });
      }
    }
    const manifest = JSON.parse(readFileSync(join(DIR, '../../app-manifest.json'), 'utf8'));
    expect(manifest.default_permissions).toEqual({
      contents: 'write',
      pull_requests: 'write',
      metadata: 'read',
    });
  });

  it('only hands the token to the publish engine step', () => {
    for (const [name, job] of Object.entries(wf.jobs)) {
      for (const step of job.steps ?? []) {
        if (step.env && 'GITHUB_TOKEN' in step.env) expect(SECRET_READERS, name).toContain(name);
      }
    }
  });
});

describe('release.yml', () => {
  const wf = load('release.yml');

  it('starts with a version tag or by hand, and grants nothing by default', () => {
    expect(wf.on).toEqual({
      push: { tags: ['v[0-9]+.[0-9]+.[0-9]+'] },
      workflow_dispatch: null,
    });
    expect(wf.permissions).toEqual({});
  });

  it('keeps the code of dependencies away from every write permission', () => {
    expect(wf.jobs['build']?.permissions).toEqual({ contents: 'read' });
    for (const name of ['attest', 'publish']) {
      expect(JSON.stringify(wf.jobs[name]), name).not.toMatch(/npm |npx /);
    }
  });

  it('attests the committed bundle, without running anything, after reproducing it', () => {
    const job = wf.jobs['attest'];
    expect(job?.needs).toBe('build');
    expect(job?.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
      attestations: 'write',
    });
    expect((job?.steps ?? []).every((s) => s.run === undefined)).toBe(true);
    expect(job?.steps?.at(-1)?.with).toEqual({ 'subject-path': 'dist/index.js' });
  });

  it('publishes only from a tag', () => {
    expect(wf.jobs['publish']?.if).toBe("${{ github.ref_type == 'tag' }}");
    expect(wf.jobs['publish']?.permissions).toEqual({ contents: 'write' });
  });
});

describe('ci.yml', () => {
  it('runs with read-only contents by default', () => {
    expect(load('ci.yml').permissions).toEqual({ contents: 'read' });
  });
});
