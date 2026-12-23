import { describe, expect, it, vi } from 'vitest';
import {
  GitHubApiError,
  GitHubClient,
  RequestLimitError,
  parsePullRequestEvent,
} from '../../src/github/index.ts';

type Call = { method: string; url: string; body?: unknown };

function fakeFetch(handler: (c: Call) => Response): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: String(url),
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}
const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers });

const make = (fetchImpl: typeof fetch): GitHubClient =>
  new GitHubClient({ token: 'tok-1234567', repository: 'o/r', fetchImpl, retryDelayMs: 1 });

describe('GitHubClient limits', () => {
  const limited = (fetchImpl: typeof fetch, maxRequests: number, signal: AbortSignal) =>
    new GitHubClient({
      token: 'tok-1234567',
      repository: 'o/r',
      fetchImpl,
      limits: { maxRequests, signal },
    });

  it('counts the retries, and sends nothing past the limit', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({}, 500));
    const client = limited(fetchImpl, 1, new AbortController().signal);
    await expect(client.getCurrentHeadSha(1)).rejects.toThrow(RequestLimitError);
    expect(calls).toHaveLength(1);
  });

  it('does not wait as long as GitHub asks once the time is over', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({}, 429, { 'retry-after': '60' }));
    const started = Date.now();
    const client = limited(fetchImpl, 9, AbortSignal.timeout(50));
    await expect(client.getCurrentHeadSha(1)).rejects.toThrow(RequestLimitError);
    expect(calls).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('GitHubClient sticky comment', () => {
  it('creates the comment when none exists', async () => {
    const { fetchImpl, calls } = fakeFetch((c) =>
      c.method === 'GET' ? json([]) : json({ id: 11 }, 201),
    );
    const r = await make(fetchImpl).upsertStickyComment(7, '<!-- m -->', 'body');
    expect(r).toEqual({ id: 11, created: true });
    expect(calls[1]).toMatchObject({
      method: 'POST',
      url: 'https://api.github.com/repos/o/r/issues/7/comments',
      body: { body: 'body' },
    });
  });

  it('edits the bot comment in place instead of adding another (idempotency)', async () => {
    const { fetchImpl, calls } = fakeFetch((c) =>
      c.method === 'GET'
        ? json([{ id: 5, body: 'x <!-- m -->', user: { type: 'Bot' } }])
        : json({ id: 5 }),
    );
    const r = await make(fetchImpl).upsertStickyComment(7, '<!-- m -->', 'new');
    expect(r).toEqual({ id: 5, created: false });
    expect(calls[1]).toMatchObject({
      method: 'PATCH',
      url: 'https://api.github.com/repos/o/r/issues/comments/5',
    });
  });

  it('ignores marker comments written by humans (no hijacking)', async () => {
    const { fetchImpl, calls } = fakeFetch((c) =>
      c.method === 'GET'
        ? json([{ id: 5, body: '<!-- m -->', user: { type: 'User' } }])
        : json({ id: 12 }, 201),
    );
    const r = await make(fetchImpl).upsertStickyComment(7, '<!-- m -->', 'b');
    expect(r.created).toBe(true);
    expect(calls.at(-1)?.method).toBe('POST');
  });

  it('retries 5xx and rate limits, then succeeds', async () => {
    let n = 0;
    const { fetchImpl } = fakeFetch(() =>
      ++n < 3
        ? json({}, n === 1 ? 502 : 429, { 'retry-after': '0' })
        : json({ head: { sha: 'abc' } }),
    );
    await expect(make(fetchImpl).getCurrentHeadSha(1)).resolves.toBe('abc');
    expect(n).toBe(3);
  });

  it('surfaces permission errors with their status and never the token', async () => {
    const { fetchImpl } = fakeFetch(() =>
      json({ message: 'Resource not accessible by integration' }, 403),
    );
    const err = await make(fetchImpl)
      .listComments(1)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubApiError);
    expect((err as GitHubApiError).status).toBe(403);
    expect(String((err as Error).message)).not.toContain('tok-1234567');
  });

  it('sends the token only as a bearer header', async () => {
    const seen = vi.fn();
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen(url, (init?.headers as Record<string, string>)['authorization']);
      return json([]);
    }) as unknown as typeof fetch;
    await make(fetchImpl).listComments(3);
    expect(seen).toHaveBeenCalledWith(expect.not.stringContaining('tok-'), 'Bearer tok-1234567');
  });
});

describe('pull_request event parsing', () => {
  const payload = (over: Record<string, unknown> = {}) => ({
    pull_request: {
      number: 3,
      draft: false,
      user: { login: 'alice' },
      labels: [{ name: 'a' }, { name: 'remediation-engine:skip' }],
      head: { sha: 'a'.repeat(40), ref: 'feature', repo: { full_name: 'fork/r' } },
      base: { sha: 'b'.repeat(40), ref: 'main' },
      ...over,
    },
  });

  it('extracts the context, including fork origin and labels', () => {
    const pr = parsePullRequestEvent(payload(), 'o/r');
    expect(pr).toMatchObject({
      number: 3,
      author: 'alice',
      headRef: 'feature',
      headRepository: 'fork/r',
      labels: ['a', 'remediation-engine:skip'],
    });
  });

  it('treats a deleted fork repository as a fork', () => {
    const pr = parsePullRequestEvent(
      payload({ head: { sha: 'a'.repeat(40), ref: 'f', repo: null } }),
      'o/r',
    );
    expect(pr.headRepository).not.toBe('o/r');
  });

  it('rejects payloads without valid SHAs', () => {
    expect(() => parsePullRequestEvent({}, 'o/r')).toThrow();
    expect(() =>
      parsePullRequestEvent(payload({ head: { sha: 'zz', ref: 'f' } }), 'o/r'),
    ).toThrow();
  });
});
