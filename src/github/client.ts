import { EngineError, registerSecret, toErrorMessage } from '../shared/index.ts';

export interface GitHubClientOptions {
  readonly token: string;
  readonly repository: string;
  readonly apiUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly retryDelayMs?: number;
}

export interface PullRequestState {
  readonly state: 'open' | 'closed' | 'merged';
  readonly headSha: string;
  readonly headRef: string;
  readonly baseRef: string;
}

export interface CommitDetails {
  readonly sha: string;
  readonly message: string;
  readonly treeSha: string;
  readonly parents: readonly string[];
}

export interface ComparedCommit {
  readonly sha: string;
  readonly message: string;
  readonly authorLogin: string;
  readonly authorType: string;
}

interface ApiCommit {
  sha: string;
  commit: { message: string };
  author?: { login?: string; type?: string } | null;
}

const comparedCommit = (c: ApiCommit): ComparedCommit => ({
  sha: c.sha,
  message: c.commit.message,
  authorLogin: c.author?.login ?? '',
  authorType: c.author?.type ?? '',
});

export interface RemediationPullRequest {
  readonly number: number;
  readonly url: string;
  readonly baseRef: string;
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
    let lastMessage = '';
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
      lastMessage = await errorMessage(res);
      const retriable = res.status === 429 || res.status >= 500 || this.isRateLimited(res);
      if (!retriable || attempt === 3) break;
      await this.sleep(attempt, res.headers.get('retry-after') ?? undefined);
    }
    throw new GitHubApiError(method, path, lastStatus, lastMessage);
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

  private get repoPath(): string {
    return `/repos/${this.o.repository}`;
  }

  async getPullRequest(prNumber: number): Promise<PullRequestState> {
    const pr = await this.request<{
      state: string;
      merged?: boolean;
      head: { sha: string; ref: string };
      base: { ref: string };
    }>('GET', `${this.repoPath}/pulls/${prNumber}`);
    return {
      state: pr.merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open',
      headSha: pr.head.sha,
      headRef: pr.head.ref,
      baseRef: pr.base.ref,
    };
  }

  /** SHA a branch points at, or `null` when it does not exist. */
  async getBranchSha(branch: string): Promise<string | null> {
    try {
      const ref = await this.request<{ object: { sha: string } }>(
        'GET',
        `${this.repoPath}/git/ref/heads/${branch}`,
      );
      return ref.object.sha;
    } catch (e) {
      if (e instanceof GitHubApiError && e.status === 404) return null;
      throw e;
    }
  }

  async getCommit(sha: string): Promise<CommitDetails> {
    const c = await this.request<{
      sha: string;
      message: string;
      tree: { sha: string };
      parents: { sha: string }[];
    }>('GET', `${this.repoPath}/git/commits/${sha}`);
    return {
      sha: c.sha,
      message: c.message,
      treeSha: c.tree.sha,
      parents: c.parents.map((p) => p.sha),
    };
  }

  /** Commits reachable from `head` but not from `base` (oldest first), with their GitHub author. */
  async compareCommits(base: string, head: string): Promise<ComparedCommit[]> {
    const r = await this.request<{ commits: ApiCommit[] }>(
      'GET',
      `${this.repoPath}/compare/${base}...${head}?per_page=100`,
    );
    return r.commits.map(comparedCommit);
  }

  /** Commits of a pull request, which outlive its branch. GitHub lists at most 250. */
  async listPullRequestCommits(prNumber: number): Promise<ComparedCommit[]> {
    const out: ComparedCommit[] = [];
    for (let page = 1; page <= 3; page++) {
      const items = await this.request<ApiCommit[]>(
        'GET',
        `${this.repoPath}/pulls/${prNumber}/commits?per_page=100&page=${page}`,
      );
      out.push(...items.map(comparedCommit));
      if (items.length < 100) break;
    }
    return out;
  }

  /** UTF-8 content of a file at a revision (blob API, so files over 1 MB work). */
  async getFileText(path: string, ref: string): Promise<string> {
    const entry = await this.request<{ sha: string }>(
      'GET',
      `${this.repoPath}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`,
    );
    const blob = await this.request<{ content: string; encoding: string }>(
      'GET',
      `${this.repoPath}/git/blobs/${entry.sha}`,
    );
    if (blob.encoding !== 'base64')
      throw new EngineError('GITHUB_API_ERROR', `Unexpected blob encoding for ${path}.`);
    return Buffer.from(blob.content, 'base64').toString('utf8');
  }

  async createBlob(content: string): Promise<string> {
    const r = await this.request<{ sha: string }>('POST', `${this.repoPath}/git/blobs`, {
      content,
      encoding: 'utf-8',
    });
    return r.sha;
  }

  async createTree(
    baseTree: string,
    files: readonly { path: string; blobSha: string }[],
  ): Promise<string> {
    const r = await this.request<{ sha: string }>('POST', `${this.repoPath}/git/trees`, {
      base_tree: baseTree,
      tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', sha: f.blobSha })),
    });
    return r.sha;
  }

  /** Creates a commit without author fields, so GitHub attributes it to the authenticated identity. */
  async createCommit(message: string, treeSha: string, parentSha: string): Promise<string> {
    const r = await this.request<{ sha: string }>('POST', `${this.repoPath}/git/commits`, {
      message,
      tree: treeSha,
      parents: [parentSha],
    });
    return r.sha;
  }

  async createBranch(branch: string, sha: string): Promise<void> {
    await this.request('POST', `${this.repoPath}/git/refs`, { ref: `refs/heads/${branch}`, sha });
  }

  async forceUpdateBranch(branch: string, sha: string): Promise<void> {
    await this.request('PATCH', `${this.repoPath}/git/refs/heads/${branch}`, { sha, force: true });
  }

  async deleteBranch(branch: string): Promise<void> {
    try {
      await this.request('DELETE', `${this.repoPath}/git/refs/heads/${branch}`);
    } catch (e) {
      if (e instanceof GitHubApiError && (e.status === 404 || e.status === 422)) return;
      throw e;
    }
  }

  /** The open pull request whose head is `branch` in this repository, if any. */
  async findOpenPullRequest(branch: string): Promise<RemediationPullRequest | null> {
    const owner = this.o.repository.split('/')[0] ?? '';
    const list = await this.request<{ number: number; html_url: string; base: { ref: string } }[]>(
      'GET',
      `${this.repoPath}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=10`,
    );
    const first = list[0];
    return first ? { number: first.number, url: first.html_url, baseRef: first.base.ref } : null;
  }

  async createPullRequest(spec: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<RemediationPullRequest> {
    const r = await this.request<{ number: number; html_url: string; base: { ref: string } }>(
      'POST',
      `${this.repoPath}/pulls`,
      spec,
    );
    return { number: r.number, url: r.html_url, baseRef: r.base.ref };
  }

  async updatePullRequest(
    prNumber: number,
    patch: { title?: string; body?: string; state?: 'open' | 'closed' },
  ): Promise<void> {
    await this.request('PATCH', `${this.repoPath}/pulls/${prNumber}`, patch);
  }

  async createComment(prNumber: number, body: string): Promise<void> {
    await this.request('POST', `${this.repoPath}/issues/${prNumber}/comments`, { body });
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
  /** The `message` GitHub returned (e.g. "Repository rule violations found"); never a token. */
  readonly apiMessage: string;

  constructor(method: string, path: string, status: number, apiMessage = '') {
    super(
      'GITHUB_API_ERROR',
      `${method} ${path.split('?')[0] ?? path} failed with HTTP ${status}${apiMessage ? `: ${apiMessage}` : ''}.`,
    );
    this.status = status;
    this.apiMessage = apiMessage;
  }
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: unknown };
    return typeof body.message === 'string' ? body.message.slice(0, 300) : '';
  } catch {
    return '';
  }
}
