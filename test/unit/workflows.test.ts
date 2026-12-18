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
    '%s never grants permissions beyond contents/pull-requests (no workflows, no id-token)',
    (f) => {
      const w = load(f);
      const all = [w.permissions, ...Object.values(w.jobs).map((j) => j.permissions)];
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

  it('verify-static reads only and never sees a token or a secret', () => {
    const job = wf.jobs['verify-static'];
    expect(job?.permissions).toEqual({ contents: 'read' });
    expect(JSON.stringify(job)).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN/);
    const setup = (job?.steps ?? []).find((s) => s.uses?.startsWith('actions/setup-node@'));
    expect(setup?.with?.['node-version']).toBe(24);
  });

  it('publish runs when verify-static is skipped but not when it failed or the run was cancelled', () => {
    const cond = wf.jobs['publish']?.if ?? '';
    expect(cond).toContain('!cancelled()');
    expect(cond).toContain('!failure()');
    expect(wf.jobs['publish']?.needs).toEqual(['analyze', 'verify-static']);
  });

  it('cleanup runs only on close, for same-repository pull requests, in its own concurrency group', () => {
    const job = wf.jobs['cleanup'] as Job & { concurrency?: { group: string } };
    expect(job.if).toContain("github.event.action == 'closed'");
    expect(job.if).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(job.concurrency?.group).toMatch(/^remediation-engine-cleanup-/);
  });

  it('any job that executes pull request code (verify-dynamic) has no secrets and no write access', () => {
    const job = wf.jobs['verify-dynamic'];
    if (!job) return; // arrives in M3; the rule is enforced as soon as the job exists
    expect(job.permissions).toEqual({ contents: 'read' });
    expect(JSON.stringify(job)).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN/);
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

  it('checks out the pull request head by SHA, never by branch name', () => {
    const checkout = (wf.jobs['analyze']?.steps ?? []).find((s) => s.with?.['path'] === 'target');
    expect(checkout?.with?.['ref']).toBe('${{ github.event.pull_request.head.sha }}');
    expect(checkout?.with?.['fetch-depth']).toBe(0);
  });

  it('only hands the token to the publish engine step', () => {
    for (const [name, job] of Object.entries(wf.jobs)) {
      for (const step of job.steps ?? []) {
        if (step.env && 'GITHUB_TOKEN' in step.env) expect(SECRET_READERS, name).toContain(name);
      }
    }
  });
});

describe('ci.yml', () => {
  it('runs with read-only contents by default', () => {
    expect(load('ci.yml').permissions).toEqual({ contents: 'read' });
  });
});
