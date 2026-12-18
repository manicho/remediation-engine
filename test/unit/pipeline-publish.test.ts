import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ARTIFACT_FILES, writeArtifact } from '../../src/audit/index.ts';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { schemaErrors, createLogger } from '../../src/shared/index.ts';
import { FAKE_TOKEN, analysis, secretFinding, xssFinding } from '../helpers/records.ts';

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

function api(handler: (method: string, url: string) => Response) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${new URL(String(url)).pathname}`);
    return handler(method, String(url));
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
    const { calls, fetchImpl } = api((m) =>
      m === 'GET' ? new Response('[]') : new Response('{"id":3}', { status: 201 }),
    );
    expect(await run(baseEnv(dir, summary, { GITHUB_TOKEN: FAKE_TOKEN }), fetchImpl)).toBe(0);
    expect(calls).toEqual([
      'GET /repos/o/r/issues/7/comments',
      'POST /repos/o/r/issues/7/comments',
    ]);
    const rec = JSON.parse(readFileSync(join(dir, 'remediation-run.json'), 'utf8'));
    expect(schemaErrors('remediation-run', rec)).toEqual([]);
    expect(rec.publication).toEqual({ status: 'comment-created', commentId: 3 });
    expect(readFileSync(summary, 'utf8')).toContain('No new findings');
  });

  it('re-running updates the same comment (no duplicates)', async () => {
    const { dir, summary } = await setup();
    const { calls, fetchImpl } = api((m) =>
      m === 'GET'
        ? new Response(
            '[{"id":3,"body":"<!-- remediation-engine:summary -->","user":{"type":"Bot"}}]',
          )
        : new Response('{"id":3}'),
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
    const { fetchImpl } = api(
      () => new Response('{"message":"Resource not accessible"}', { status: 403 }),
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
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      if (init?.method === 'POST') posted = String(init.body);
      return new Response(init?.method === 'GET' ? '[]' : '{"id":1}', { status: 200 });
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
    const { fetchImpl } = api((m) =>
      m === 'GET' ? new Response('[]') : new Response('{"id":3}', { status: 201 }),
    );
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
