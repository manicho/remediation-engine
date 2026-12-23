import { ARTIFACT_FILES, writeArtifact } from '../audit/index.ts';
import type {
  FixStateReason,
  FixStatesRecord,
  FixVerdict,
  MergedFixState,
  PullRequestContext,
} from '../domain/index.ts';
import { GitHubClient, RequestLimitError } from '../github/index.ts';
import type { FileText, GitHubClientOptions, MergedPullRequest } from '../github/index.ts';
import { fixCommits, remediationBranch } from '../publication/index.ts';
import type { FixCommit } from '../publication/index.ts';
import { fixTarget, judgeFix } from '../remediation/index.ts';
import { toErrorMessage } from '../shared/index.ts';
import { artifactDir } from './analyze.ts';
import type { PipelineContext } from './context.ts';

/** Bounds of the whole signal: it runs with a write token in a job of 5 minutes. */
export const FIX_STATE_LIMITS = {
  pullRequests: 10,
  requests: 100,
  fileBytes: 5 * 1024 * 1024,
  milliseconds: 90_000,
} as const;

export interface FixStatesInput {
  readonly pr: PullRequestContext;
  readonly merged: boolean;
  readonly run: { readonly id: string; readonly url?: string };
  readonly client: GitHubClientOptions;
}

/**
 * Records what became of the fixes a person merged into a pull request that has ended (ADR-043).
 * Everything is read through the API and compared as text. It never throws: this is accessory to
 * the cleanup, which has already finished. Returns a sentence for the summary, if there is one.
 */
export async function recordFixStates(
  ctx: PipelineContext,
  input: FixStatesInput,
): Promise<string | undefined> {
  const { pr, run } = input;
  try {
    const { fixes, complete } = await mergedFixStates(ctx, input);
    if (fixes.length === 0 && complete) return undefined;
    const record: FixStatesRecord = {
      schemaVersion: '1.0.0',
      repository: pr.repository,
      recordedAt: ctx.now().toISOString(),
      run: { id: run.id, ...(run.url ? { url: run.url } : {}) },
      originalPullRequest: pr.number,
      originalOutcome: input.merged ? 'merged' : 'closed',
      headSha: pr.headSha,
      complete,
      fixes,
    };
    await writeArtifact(
      artifactDir(ctx),
      ARTIFACT_FILES['remediation-fix-states'],
      'remediation-fix-states',
      record,
    );
    const count = (state: MergedFixState['state']) => fixes.filter((f) => f.state === state).length;
    const text = `Merged fixes: ${count('kept')} kept, ${count('reverted')} reverted, ${count('undetermined')} undetermined${complete ? '' : ' (some could not be looked up)'}.`;
    ctx.log.info(text);
    return text;
  } catch (e) {
    ctx.log.warning(`The state of the merged fixes was not recorded: ${toErrorMessage(e)}`);
    return undefined;
  }
}

async function mergedFixStates(
  ctx: PipelineContext,
  { pr, client: options }: FixStatesInput,
): Promise<Pick<FixStatesRecord, 'fixes' | 'complete'>> {
  const signal = AbortSignal.timeout(FIX_STATE_LIMITS.milliseconds);
  const client = new GitHubClient({
    ...options,
    limits: { maxRequests: FIX_STATE_LIMITS.requests, signal },
  });
  const fixes: MergedFixState[] = [];
  let complete = true;
  const failed = (e: unknown): FixStateReason => {
    ctx.log.warning(`Merged fixes: ${toErrorMessage(e)}`);
    return e instanceof RequestLimitError || signal.aborted ? 'limit-reached' : 'api-error';
  };

  let pulls: MergedPullRequest[];
  try {
    // A pull request merged into another branch put nothing in this one.
    pulls = (await client.listMergedPullRequests(remediationBranch(pr.number))).filter(
      (p) => p.baseRef === pr.headRef,
    );
  } catch (e) {
    failed(e);
    return { fixes, complete: false };
  }
  if (pulls.length > FIX_STATE_LIMITS.pullRequests) complete = false;

  const files = new Map<string, Promise<FileText>>();
  const read = (path: string, ref: string): Promise<FileText> => {
    const key = `${ref}:${path}`;
    const known = files.get(key);
    if (known) return known;
    const file = client.readFileText(path, ref, FIX_STATE_LIMITS.fileBytes);
    files.set(key, file);
    return file;
  };

  for (const pull of pulls.slice(0, FIX_STATE_LIMITS.pullRequests)) {
    let commits: FixCommit[];
    try {
      // A branch with the engine's prefix and none of its commits carries no fix.
      ({ commits } = await fixCommits(client, pull.number));
    } catch (e) {
      failed(e);
      complete = false;
      continue;
    }
    for (const commit of commits) {
      const verdict = await stateOf(client, read, pr, pull, commit).catch(
        (e: unknown): FixVerdict => ({ state: 'undetermined', reason: failed(e) }),
      );
      fixes.push({ remediationPullRequest: pull.number, ...commit.fix, ...verdict });
    }
  }
  return { fixes, complete };
}

async function stateOf(
  client: GitHubClient,
  read: (path: string, ref: string) => Promise<FileText>,
  pr: PullRequestContext,
  pull: MergedPullRequest,
  { message, sha, parentSha }: FixCommit,
): Promise<FixVerdict> {
  const undetermined = (reason: FixStateReason): FixVerdict => ({ state: 'undetermined', reason });
  const target = fixTarget(message);
  if (!target || !parentSha) return undetermined('fix-not-recognized');
  const now = await read(target.path, pr.headSha);
  if (!now.ok) return undetermined(now.reason);
  const before = await read(target.path, parentSha);
  const after = await read(target.path, sha);
  if (!before.ok || !after.ok) return undetermined('fix-not-recognized');
  const verdict = judgeFix(target, before.text, after.text, now.text);
  if (verdict.state !== 'reverted') return verdict;

  // The same text would be there if the fix had never been in place, or if the event carried a head
  // from before the merge. Neither is a revert.
  const merged = pull.mergeSha ? await read(target.path, pull.mergeSha) : undefined;
  if (
    !pull.mergeSha ||
    !merged?.ok ||
    judgeFix(target, before.text, after.text, merged.text).state !== 'kept'
  ) {
    return undetermined('changed-before-merge');
  }
  // An old head is a real one only if the branch was moved back to it.
  if (
    (await client.isBehind(pull.mergeSha, pr.headSha)) &&
    (await client.getBranchSha(pr.headRef)) !== pr.headSha
  ) {
    return undetermined('head-before-merge');
  }
  return verdict;
}
