import { EngineError, registerSecret, toErrorMessage } from '../shared/index.ts';

export interface GitHubClientOptions {
  readonly token: string;
  readonly repository: string;
  readonly apiUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly retryDelayMs?: number;
}

export interface CommentInfo {
  readonly id: number;
  readonly body: string;
  readonly userType: string;
}

/** Minimal GitHub REST client over `fetch` with retries (backoff, `retry-after`). */
export class GitHubClient {
  private readonly o: GitHubClientOptions;
  private readonly base: string;

  constructor(options: GitHubClientOptions) {
    registerSecret(options.token);
    this.o = options;
    this.base = (options.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const doFetch = this.o.fetchImpl ?? fetch;
    let lastStatus = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      let res: Response;
      try {
        res = await doFetch(`${this.base}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${this.o.token}`,
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': 'remediation-engine',
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      } catch (e) {
        if (attempt === 3) {
          throw new EngineError(
            'GITHUB_API_ERROR',
            `${method} ${path} failed: ${toErrorMessage(e)}`,
          );
        }
        await this.sleep(attempt, undefined);
        continue;
      }
      if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
      lastStatus = res.status;
      const retriable = res.status === 429 || res.status >= 500 || this.isRateLimited(res);
      if (!retriable || attempt === 3) break;
      await this.sleep(attempt, res.headers.get('retry-after') ?? undefined);
    }
    throw new GitHubApiError(method, path, lastStatus);
  }

  private isRateLimited(res: Response): boolean {
    return res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0';
  }

  private async sleep(attempt: number, retryAfter: string | undefined): Promise<void> {
    const seconds = Number(retryAfter);
    const ms =
      Number.isFinite(seconds) && seconds > 0
        ? Math.min(seconds * 1000, 60_000)
        : (this.o.retryDelayMs ?? 1000) * 2 ** attempt;
    await new Promise((r) => setTimeout(r, ms));
  }

  async getCurrentHeadSha(prNumber: number): Promise<string> {
    const pr = await this.request<{ head: { sha: string } }>(
      'GET',
      `/repos/${this.o.repository}/pulls/${prNumber}`,
    );
    return pr.head.sha;
  }

  async listComments(prNumber: number): Promise<CommentInfo[]> {
    const out: CommentInfo[] = [];
    for (let page = 1; page <= 10; page++) {
      const items = await this.request<{ id: number; body?: string; user?: { type?: string } }[]>(
        'GET',
        `/repos/${this.o.repository}/issues/${prNumber}/comments?per_page=100&page=${page}`,
      );
      for (const c of items) {
        out.push({ id: c.id, body: c.body ?? '', userType: c.user?.type ?? '' });
      }
      if (items.length < 100) break;
    }
    return out;
  }

  /**
   * Creates the single sticky comment or edits it in place. Only comments written by a bot that
   * contain the marker are considered ours, so a user cannot hijack the marker.
   */
  async upsertStickyComment(
    prNumber: number,
    marker: string,
    body: string,
  ): Promise<{ id: number; created: boolean }> {
    const existing = (await this.listComments(prNumber)).find(
      (c) => c.userType === 'Bot' && c.body.includes(marker),
    );
    if (existing) {
      await this.request('PATCH', `/repos/${this.o.repository}/issues/comments/${existing.id}`, {
        body,
      });
      return { id: existing.id, created: false };
    }
    const created = await this.request<{ id: number }>(
      'POST',
      `/repos/${this.o.repository}/issues/${prNumber}/comments`,
      { body },
    );
    return { id: created.id, created: true };
  }
}

export class GitHubApiError extends EngineError {
  readonly status: number;

  constructor(method: string, path: string, status: number) {
    super(
      'GITHUB_API_ERROR',
      `${method} ${path.split('?')[0] ?? path} failed with HTTP ${status}.`,
    );
    this.status = status;
  }
}
