import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ARTIFACT_FILES, writeArtifact } from '../../src/audit/index.ts';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { schemaErrors, createLogger } from '../../src/shared/index.ts';
import { FAKE_TOKEN, SHA_A, analysis, secretFinding, xssFinding } from '../helpers/records.ts';

async function setup(a = analysis()) {
  const dir = mkdtempSync(join(tmpdir(), 're-pub-'));
  await writeArtifact(dir, ARTIFACT_FILES.analysis, 'analysis', a);
  const summary = join(dir, 'summary.md');
  writeFileSync(summary, '');
  return { dir, summary };
}

const baseEnv = (
  dir: string,
  summary: string,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv => ({
  INPUT_MODE: 'publish',
  'INPUT_ARTIFACT-DIR': dir,
  GITHUB_REPOSITORY: 'o/r',
  GITHUB_RUN_ID: '42',
  GITHUB_STEP_SUMMARY: summary,
  ...extra,
});

/**
 * Fake GitHub API routed by path. Defaults describe a pull request whose head is still the analyzed
 * one, with no remediation branch, no remediation pull request and no comment of the engine yet.
 */
function api(
  overrides: (method: string, path: string, search: string) => Response | undefined = () =>
    undefined,
) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const u = new URL(String(url));
    calls.push(`${method} ${u.pathname}`);
    const custom = overrides(method, u.pathname, u.search);
    if (custom) return custom;
    if (method === 'GET' && u.pathname === '/repos/o/r/pulls/7') {
      return new Response(
        JSON.stringify({
          state: 'open',
          head: { sha: SHA_A, ref: 'feature' },
          base: { ref: 'main' },
        }),
      );
    }
    if (method === 'GET' && u.pathname.includes('/git/ref/heads/')) {
      return new Response('{"message":"Not Found"}', { status: 404 });
    }
    if (method === 'GET') return new Response('[]');
    return new Response('{"id":3}', { status: 201 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const run = (env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch) =>
  main(env, {
    log: createLogger(() => undefined),
    runner: new ProcessToolRunner(),
    ...(fetchImpl ? { fetchImpl } : {}),
  });

describe('publish mode', () => {
  it('S1: posts the single comment and writes a valid remediation-run.json', async () => {
    const { dir, summary } = await setup();
    const { calls, fetchImpl } = api();
    expect(await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl)).toBe(0);
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([
      'POST /repos/o/r/issues/7/comments',
    ]);
    // Nothing to remediate: the branch is looked up, never created.
    expect(calls.some((c) => c.includes('/git/refs') || c.includes('/git/commits'))).toBe(false);
    const rec = JSON.parse(readFileSync(join(dir, 'remediation-run.json'), 'utf8'));
    expect(schemaErrors('remediation-run', rec)).toEqual([]);
    expect(rec.publication).toEqual({
      status: 'comment-created',
      commentId: 3,
      remediation: { status: 'none' },
    });
    expect(readFileSync(summary, 'utf8')).toContain('No new findings');
  });

  it('estimates the minutes of each job that ran, rounded up (RF-27)', async () => {
    const { dir, summary } = await setup();
    const { fetchImpl } = api();
    const times = { RE_ANALYZE_MS: '61000', RE_PROPOSE_MS: '', RE_VERIFY_STATIC_MS: '900' };
    await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN, ...times }), fetchImpl);
    const rec = JSON.parse(readFileSync(join(dir, 'remediation-run.json'), 'utf8'));
    expect(rec.cost.actionsMinutesByJob).toEqual({ analyze: 2, 'verify-static': 1, publish: 1 });
    expect(readFileSync(summary, 'utf8')).toContain('≈ 4 Actions minutes');
  });

  it('re-running updates the same comment (no duplicates)', async () => {
    const { dir, summary } = await setup();
    const { calls, fetchImpl } = api((m, path) =>
      m === 'GET' && path.endsWith('/comments')
        ? new Response(
            '[{"id":3,"body":"<!-- remediation-engine:summary -->","user":{"type":"Bot"}}]',
          )
        : m === 'PATCH'
          ? new Response('{"id":3}')
          : undefined,
    );
    await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl);
    expect(calls).toContain('PATCH /repos/o/r/issues/comments/3');
    expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(0);
  });

  it('S6: forks get the job summary only and no API call is made', async () => {
    const fork = analysis({
      mode: 'DETECT_ONLY',
      modeReason: 'DETECT_ONLY_FORK',
      pullRequest: { ...analysis().pullRequest, origin: 'fork' },
      findings: { new: [xssFinding], preexistingSummary: { count: 0, byCategory: {} } },
    });
    const { dir, summary } = await setup(fork);
    const { calls, fetchImpl } = api(() => new Response('{}'));
    expect(await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl)).toBe(0);
    expect(calls).toEqual([]);
    const rec = JSON.parse(readFileSync(join(dir, 'remediation-run.json'), 'utf8'));
    expect(rec.publication.status).toBe('summary-only');
    expect(readFileSync(summary, 'utf8')).toContain('Detection only');
  });

  it('degrades to the job summary when the token cannot comment (read-only token)', async () => {
    const { dir, summary } = await setup();
    const { fetchImpl } = api((m, path) =>
      path.endsWith('/comments')
        ? new Response('{"message":"Resource not accessible"}', { status: 403 })
        : undefined,
    );
    expect(await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl)).toBe(0);
    const rec = JSON.parse(readFileSync(join(dir, 'remediation-run.json'), 'utf8'));
    expect(rec.publication.status).toBe('summary-only');
    expect(rec.publication.reason).toContain('403');
  });

  it('S11: skipped runs write the summary and make no API call', async () => {
    const { dir, summary } = await setup(analysis({ mode: 'SKIP', modeReason: 'SKIP_LABEL' }));
    const { calls, fetchImpl } = api(() => new Response('{}'));
    await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl);
    expect(calls).toEqual([]);
    expect(readFileSync(summary, 'utf8')).toContain('remediation-engine:skip');
  });

  it('S5: the secret never reaches the comment, summary or record', async () => {
    const secret = ['S3cret', 'Value', 'ABCDEFGH12345'].join('-');
    const a = analysis({
      findings: {
        new: [xssFinding, secretFinding],
        preexistingSummary: { count: 0, byCategory: {} },
      },
    });
    const { dir, summary } = await setup(a);
    let posted = '';
    const { fetchImpl: inner } = api();
    const fetchImpl = (async (u: string, init?: RequestInit) => {
      if (init?.method === 'POST') posted = String(init.body);
      return inner(u, init);
    }) as unknown as typeof fetch;
    await run(
      baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN, MY_SECRET_KEY: secret }),
      fetchImpl,
    );
    for (const text of [
      posted,
      readFileSync(summary, 'utf8'),
      readFileSync(join(dir, 'remediation-run.json'), 'utf8'),
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(posted).toContain('src/conf.js');
  });

  it('engine errors in the analysis make the job fail after reporting', async () => {
    const { dir, summary } = await setup(
      analysis({
        errors: [{ code: 'ANALYZER_FAILED', stage: 'analyze', message: 'opengrep (head) failed' }],
      }),
    );
    const { fetchImpl } = api();
    expect(await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl)).toBe(1);
    expect(readFileSync(summary, 'utf8')).toContain('Limitations');
  });

  it('fails closed on a tampered analysis artifact', async () => {
    const { dir, summary } = await setup();
    const path = join(dir, 'analysis.json');
    const doc = JSON.parse(readFileSync(path, 'utf8'));
    doc.mode = 'EVERYTHING';
    writeFileSync(path, JSON.stringify(doc));
    const spy = vi.fn();
    expect(
      await run(
        baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }),
        spy as unknown as typeof fetch,
      ),
    ).toBe(1);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('leftovers of closed pull requests (ADR-044)', () => {
  const TIP = 'd'.repeat(40);
  const BASE = 'e'.repeat(40);
  const message = `fix(deps): bump a\n\nRemediation-Run-Id: 1\nRemediation-Base-Sha: ${BASE}`;
  const json = (data: unknown) => new Response(JSON.stringify(data));
  /** #5 was closed long ago and its remediation pull request, #6, is still there. */
  function leftover() {
    let exists = true;
    return api((method, path, search) => {
      const route = path.replace('/repos/o/r', '');
      if (method === 'DELETE' && route === '/git/refs/heads/remediation-engine/pr-5') {
        exists = false;
        return new Response(null, { status: 204 });
      }
      if (method !== 'GET') return undefined;
      if (route.startsWith('/git/matching-refs/')) {
        return json(exists ? [{ ref: 'refs/heads/remediation-engine/pr-5' }] : []);
      }
      if (route === '/pulls/5') {
        return json({
          state: 'closed',
          closed_at: '2020-01-01T00:00:00Z',
          head: { sha: BASE, ref: 'old' },
          base: { ref: 'main' },
        });
      }
      if (route === '/git/ref/heads/remediation-engine/pr-5' && exists) {
        return json({ object: { sha: TIP } });
      }
      if (route === `/git/commits/${TIP}`) {
        return json({ sha: TIP, message, tree: { sha: 't' }, parents: [{ sha: BASE }] });
      }
      if (route.startsWith('/compare/')) {
        return json({ commits: [{ sha: TIP, commit: { message }, author: { type: 'Bot' } }] });
      }
      if (route === '/pulls' && decodeURIComponent(search).includes('remediation-engine/pr-5')) {
        return json([{ number: 6, html_url: 'u', base: { ref: 'old' } }]);
      }
      return undefined;
    });
  }
  const writes = (calls: string[]) =>
    calls.filter((c) => !c.startsWith('GET') && !c.includes('/issues/7/'));

  it('removes them and says so in the job summary', async () => {
    const { dir, summary } = await setup();
    const { calls, fetchImpl } = leftover();
    expect(await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl)).toBe(0);
    expect(writes(calls)).toEqual([
      'POST /repos/o/r/issues/6/comments',
      'PATCH /repos/o/r/pulls/6',
      'DELETE /repos/o/r/git/refs/heads/remediation-engine/pr-5',
    ]);
    expect(readFileSync(summary, 'utf8')).toContain(
      '#5 (remediation pull request #6 closed, branch deleted)',
    );
  });

  it('are not looked for in detection-only runs', async () => {
    const { dir, summary } = await setup(
      analysis({ mode: 'DETECT_ONLY', modeReason: 'DETECT_ONLY_DEPENDENCY_BOT' }),
    );
    const { calls, fetchImpl } = leftover();
    expect(await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl)).toBe(0);
    expect(writes(calls)).toEqual([]);
    expect(calls.some((c) => c.includes('matching-refs'))).toBe(false);
  });

  it('never make the run fail', async () => {
    const { dir, summary } = await setup();
    const { fetchImpl } = api((_m, path) =>
      path.includes('matching-refs')
        ? new Response('{"message":"no"}', { status: 403 })
        : undefined,
    );
    expect(await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl)).toBe(0);
    expect(existsSync(join(dir, 'remediation-run.json'))).toBe(true);
  });
});
