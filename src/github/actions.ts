import { appendFileSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { PullRequestContext } from '../domain/index.ts';
import { EngineError } from '../shared/index.ts';

/** GitHub Actions runtime helpers (no dependency on `@actions/core`). */

export function setOutput(name: string, value: string, env: NodeJS.ProcessEnv = process.env): void {
  const file = env['GITHUB_OUTPUT'];
  if (!file) return;
  const delimiter = `ghadelimiter_${randomUUID()}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

/** GitHub truncates summaries above 1 MiB; keep a safety margin. */
const MAX_SUMMARY_BYTES = 900 * 1024;

export function appendStepSummary(markdown: string, env: NodeJS.ProcessEnv = process.env): void {
  const file = env['GITHUB_STEP_SUMMARY'];
  if (!file) return;
  const text =
    Buffer.byteLength(markdown, 'utf8') > MAX_SUMMARY_BYTES
      ? `${markdown.slice(0, MAX_SUMMARY_BYTES / 2)}\n\n_Summary truncated._\n`
      : markdown;
  appendFileSync(file, `${text}\n`);
}

export interface RunInfo {
  readonly id: string;
  readonly attempt: number;
  readonly url?: string;
  readonly repository: string;
  readonly sha?: string;
}

export function readRunInfo(env: NodeJS.ProcessEnv = process.env): RunInfo {
  const repository = env['GITHUB_REPOSITORY'];
  if (!repository) throw new EngineError('INTERNAL_ERROR', 'GITHUB_REPOSITORY is not set.');
  const id = env['GITHUB_RUN_ID'] ?? 'local';
  const server = env['GITHUB_SERVER_URL'] ?? 'https://github.com';
  return {
    id,
    attempt: Number(env['GITHUB_RUN_ATTEMPT'] ?? '1') || 1,
    ...(env['GITHUB_RUN_ID'] ? { url: `${server}/${repository}/actions/runs/${id}` } : {}),
    repository,
  };
}

interface PullRequestEvent {
  pull_request?: {
    number: number;
    draft?: boolean;
    user?: { login?: string };
    labels?: { name?: string }[];
    head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null };
    base?: { sha?: string; ref?: string };
  };
}

/** Extracts the pull request context from the `pull_request` event payload. */
export function parsePullRequestEvent(payload: unknown, repository: string): PullRequestContext {
  const pr = (payload as PullRequestEvent).pull_request;
  const sha = /^[0-9a-f]{40}$/;
  if (!pr?.head?.sha || !pr.base?.sha || !sha.test(pr.head.sha) || !sha.test(pr.base.sha)) {
    throw new EngineError('INTERNAL_ERROR', 'The event payload is not a valid pull_request event.');
  }
  return {
    repository,
    number: pr.number,
    headSha: pr.head.sha,
    headRef: pr.head.ref ?? '',
    baseSha: pr.base.sha,
    baseRef: pr.base.ref ?? '',
    author: pr.user?.login ?? '',
    labels: (pr.labels ?? []).map((l) => l.name ?? '').filter((n) => n !== ''),
    draft: pr.draft === true,
    // A deleted fork has no head repo: treat as a fork.
    headRepository: pr.head.repo?.full_name ?? 'unknown/unknown',
  };
}

/**
 * How the pull request of a `closed` event ended. `closedByAuthor`: the bot that opened it closed
 * it, which is the engine itself (only a GitHub App starts runs with its own actions).
 */
export function readClosing(env: NodeJS.ProcessEnv = process.env): {
  merged: boolean;
  closedByAuthor: boolean;
} {
  const { pull_request: pr, sender } = JSON.parse(
    readFileSync(env['GITHUB_EVENT_PATH'] ?? '', 'utf8'),
  ) as {
    pull_request?: { merged?: boolean; user?: { login?: string } };
    sender?: { login?: string; type?: string };
  };
  return {
    merged: pr?.merged === true,
    closedByAuthor:
      sender?.type === 'Bot' && sender.login !== undefined && sender.login === pr?.user?.login,
  };
}

export function readPullRequestEvent(
  repository: string,
  env: NodeJS.ProcessEnv = process.env,
): PullRequestContext {
  const path = env['GITHUB_EVENT_PATH'];
  if (!path) throw new EngineError('INTERNAL_ERROR', 'GITHUB_EVENT_PATH is not set.');
  return parsePullRequestEvent(JSON.parse(readFileSync(path, 'utf8')), repository);
}
