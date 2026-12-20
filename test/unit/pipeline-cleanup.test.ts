import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { createLogger, schemaErrors } from '../../src/shared/index.ts';
import { FAKE_TOKEN, SHA_A, SHA_B } from '../helpers/records.ts';

const commit = (subject: string, extra: string[] = [], type = 'Bot') => ({
  sha: SHA_B,
  commit: {
    message: [
      subject,
      '',
      ...(type === 'Bot'
        ? [
            'Remediation-Run-Id: 42',
            `Remediation-Finding-Id: ${'e'.repeat(64)}`,
            `Remediation-Base-Sha: ${SHA_A}`,
            'Remediation-Engine-Version: 1.0.0',
          ]
        : []),
      ...extra,
    ].join('\n'),
  },
  author: { login: 'x', type },
});
const FIX = commit('fix(security): parameterize SQL query in src/a.js', [
  'Remediation-Model: claude-opus-5-5',
  'Remediation-Prompt: sqli-parameterize@2',
]);

/** Runs the job for a closed pull request; `open` is the remediation pull request still open. */
async function cleanup(
  event: { number: number; ref: string; merged?: boolean; fork?: boolean; sender?: string },
  commits: unknown[],
  open?: number,
) {
  const dir = mkdtempSync(join(tmpdir(), 're-cleanup-'));
  const eventPath = join(dir, 'event.json');
  writeFileSync(
    eventPath,
    JSON.stringify({
      ...(event.sender ? { sender: { login: event.sender, type: 'Bot' } } : {}),
      pull_request: {
        number: event.number,
        user: { login: 'engine[bot]' },
        merged: event.merged ?? false,
        head: { sha: SHA_A, ref: event.ref, repo: { full_name: event.fork ? 'x/r' : 'o/r' } },
        base: { sha: SHA_B, ref: 'main' },
      },
    }),
  );
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const { pathname } = new URL(String(url));
    calls.push(`${method} ${pathname}`);
    if (pathname.endsWith('/commits')) return new Response(JSON.stringify(commits));
    if (pathname.includes('/git/ref/')) return new Response('{}', { status: 404 });
    if (method === 'GET' && pathname.endsWith('/pulls')) {
      return new Response(
        JSON.stringify(open ? [{ number: open, html_url: 'u', base: { ref: 'f' } }] : []),
      );
    }
    return new Response('{}');
  }) as unknown as typeof fetch;
  const code = await main(
    {
      INPUT_MODE: 'cleanup',
      'INPUT_ARTIFACT-DIR': dir,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_RUN_ID: '43',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: FAKE_TOKEN,
    },
    { log: createLogger(() => undefined), runner: new ProcessToolRunner(), fetchImpl },
  );
  const path = join(dir, 'remediation-outcome.json');
  const outcome = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
  if (outcome) expect(schemaErrors('remediation-outcome', outcome)).toEqual([]);
  return { code, calls, outcome };
}

describe('cleanup mode: how a remediation pull request ends (ADR-024)', () => {
  it.each([
    ['engine[bot]', false, undefined],
    ['engine[bot]', true, 'merged'],
    ['other[bot]', false, 'closed'],
  ])('App mode: closed by %s (merged: %s) records %s', async (sender, merged, outcome) => {
    const r = await cleanup({ number: 9, ref: 'remediation-engine/pr-7', merged, sender }, [FIX]);
    expect(r.code).toBe(0);
    expect(r.outcome?.outcome).toBe(outcome);
  });

  it.each([
    [true, 'merged'],
    [false, 'closed'],
  ])('records it when the pull request itself ends (merged: %s)', async (merged, outcome) => {
    const r = await cleanup({ number: 9, ref: 'remediation-engine/pr-7', merged }, [
      FIX,
      commit('touch up', [], 'User'),
    ]);
    expect(r.code).toBe(0);
    expect(r.outcome).toMatchObject({
      originalPullRequest: 7,
      remediationPullRequest: 9,
      outcome,
      endedBy: 'remediation-pull-request',
      foreignCommits: 1,
      fixes: [
        {
          remediatorId: 'sqli-parameterize',
          findingIds: ['e'.repeat(64)],
          runId: '42',
          model: 'claude-opus-5-5',
          promptTemplateVersion: 'sqli-parameterize@2',
        },
      ],
    });
    expect(r.calls.every((c) => c.startsWith('GET'))).toBe(true);
  });

  it('records it as closed when the original pull request ends first', async () => {
    const r = await cleanup({ number: 7, ref: 'feature', merged: true }, [FIX], 9);
    expect(r.outcome).toMatchObject({
      originalPullRequest: 7,
      remediationPullRequest: 9,
      outcome: 'closed',
      endedBy: 'original-pull-request',
    });
    expect(r.calls).toContain('PATCH /repos/o/r/pulls/9');
  });

  it.each<[string, Parameters<typeof cleanup>[0], unknown[]]>([
    ['there is no remediation pull request', { number: 7, ref: 'feature' }, []],
    [
      'the branch only borrows the name',
      { number: 9, ref: 'remediation-engine/pr-7' },
      [commit('mine', [], 'User')],
    ],
    ['the branch has another name', { number: 9, ref: 'remediation-engine/x' }, [FIX]],
    ['it comes from a fork', { number: 9, ref: 'remediation-engine/pr-7', fork: true }, [FIX]],
  ])('records nothing when %s', async (_name, event, commits) => {
    const r = await cleanup(event, commits);
    expect(r.code).toBe(0);
    expect(r.outcome).toBeUndefined();
  });
});
