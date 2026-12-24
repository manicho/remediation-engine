import type {
  PublishCode,
  PublishedFix,
  Remediation,
  RemediationPublication,
} from '../domain/index.ts';
import { GitHubApiError, RequestLimitError } from '../github/index.ts';
import type { ComparedCommit, GitHubClient } from '../github/index.ts';
import { EngineError, sha256Hex, toErrorMessage } from '../shared/index.ts';
import { applyUnifiedDiff } from './patch.ts';
import {
  TRAILER_BASE_SHA,
  TRAILER_ENGINE_VERSION,
  TRAILER_FINDING_ID,
  TRAILER_MODEL,
  TRAILER_PROMPT,
  TRAILER_RUN_ID,
  commitMessageWithTrailers,
  parseTrailers,
  trailerValues,
} from './trailers.ts';

/** The slice of the SCM adapter publication needs (Git Data API, pull requests, comments). */
export type ScmPort = Pick<
  GitHubClient,
  | 'getPullRequest'
  | 'getBranchSha'
  | 'listBranches'
  | 'getCommit'
  | 'compareCommits'
  | 'getFileText'
  | 'createBlob'
  | 'createTree'
  | 'createCommit'
  | 'createBranch'
  | 'forceUpdateBranch'
  | 'deleteBranch'
  | 'findOpenPullRequest'
  | 'createPullRequest'
  | 'updatePullRequest'
  | 'createComment'
  | 'listPullRequestCommits'
>;

const BRANCH_PREFIX = 'remediation-engine/pr-';
export const remediationBranch = (prNumber: number): string => `${BRANCH_PREFIX}${prNumber}`;

export interface PublishInput {
  readonly scm: ScmPort;
  readonly prNumber: number;
  /** Head SHA the analysis ran on. */
  readonly headSha: string;
  /** Head branch of the original pull request: base of the remediation pull request. */
  readonly headRef: string;
  readonly remediations: readonly Remediation[];
  readonly runId: string;
  readonly engineVersion: string;
  readonly title: string;
  readonly body: string;
  /** Comment left when the remediation pull request is closed because nothing is left to fix. */
  readonly closingComment: string;
}

type Ownership =
  | { readonly kind: 'absent' }
  | { readonly kind: 'engine'; readonly tipSha: string; readonly treeSha: string }
  | { readonly kind: 'foreign'; readonly detail: string };

function isEngineCommit(c: Pick<ComparedCommit, 'message' | 'authorType'>): boolean {
  return c.authorType === 'Bot' && parseTrailers(c.message)[TRAILER_RUN_ID] !== undefined;
}

/**
 * Decides whether the remediation branch holds only commits the engine made (docs §20.2 step 2).
 * Anything that cannot be proven to be the engine's is treated as foreign and never overwritten.
 */
async function inspectBranch(scm: ScmPort, branch: string): Promise<Ownership> {
  const tipSha = await scm.getBranchSha(branch);
  if (tipSha === null) return { kind: 'absent' };
  const tip = await scm.getCommit(tipSha);
  const base = parseTrailers(tip.message)[TRAILER_BASE_SHA];
  if (base === undefined) {
    return { kind: 'foreign', detail: 'The tip of the branch is not an engine commit.' };
  }
  let own: ComparedCommit[];
  try {
    own = await scm.compareCommits(base, tipSha);
  } catch {
    return { kind: 'foreign', detail: 'The history of the branch could not be verified.' };
  }
  if (!own.some((c) => c.sha === tipSha) || !own.every(isEngineCommit)) {
    return { kind: 'foreign', detail: 'The branch contains commits that the engine did not make.' };
  }
  return { kind: 'engine', tipSha, treeSha: tip.treeSha };
}

const BLOCK_STATUSES = new Set([401, 403, 404, 422]);

function blocked(detail: string, branch: string): RemediationPublication {
  return { status: 'blocked', code: 'PUBLISH_BLOCKED_BY_RULES', detail, branch };
}

const skipped = (code: PublishCode, detail: string, branch: string): RemediationPublication => ({
  status: 'skipped',
  code,
  detail,
  branch,
});

/**
 * Publishes the verified remediations as one commit each on the stable branch and opens or updates
 * the remediation pull request. Never publishes for a closed pull request, over a stale head or
 * over foreign commits.
 */
export async function publishRemediations(input: PublishInput): Promise<RemediationPublication> {
  const { scm } = input;
  const branch = remediationBranch(input.prNumber);

  const current = await scm.getPullRequest(input.prNumber);
  // The cleanup of a closed pull request may already have run: nothing would remove the branch.
  if (current.state !== 'open') {
    return skipped(
      'PUBLISH_SKIPPED_PR_CLOSED',
      `The pull request was ${current.state} while the run was in progress.`,
      branch,
    );
  }
  if (current.headSha !== input.headSha) {
    return skipped(
      'PUBLISH_SKIPPED_STALE_HEAD',
      `The pull request head moved from ${input.headSha.slice(0, 7)} to ${current.headSha.slice(0, 7)} while the run was in progress.`,
      branch,
    );
  }
  const owner = await inspectBranch(scm, branch);
  if (owner.kind === 'foreign') {
    return skipped('PUBLISH_SKIPPED_FOREIGN_COMMITS', owner.detail, branch);
  }
  const existingPr = await scm.findOpenPullRequest(branch);

  if (input.remediations.length === 0) {
    if (!existingPr && owner.kind === 'absent') return { status: 'none' };
    if (existingPr) {
      await scm.createComment(existingPr.number, input.closingComment);
      await scm.updatePullRequest(existingPr.number, { state: 'closed' });
    }
    if (owner.kind === 'engine') await scm.deleteBranch(branch);
    return { status: 'closed', branch, ...(existingPr ? { pullRequest: existingPr.number } : {}) };
  }

  try {
    const headCommit = await scm.getCommit(input.headSha);
    const files = new Map<string, string>();
    let parentSha = input.headSha;
    let parentTree = headCommit.treeSha;
    for (const r of input.remediations) {
      const wanted = [...r.patch.changedFiles];
      for (const path of wanted) {
        if (!files.has(path)) files.set(path, await scm.getFileText(path, input.headSha));
      }
      const next = applyUnifiedDiff(Object.fromEntries(files), r.patch.unifiedDiff);
      const entries: { path: string; blobSha: string }[] = [];
      for (const [path, content] of Object.entries(next)) {
        const expected = r.patch.results?.[path];
        if (expected === undefined || sha256Hex(content) !== expected) {
          throw new EngineError(
            'INTERNAL_ERROR',
            `The patched ${path} does not match the verified result (remediation ${r.id}); nothing is published.`,
          );
        }
        files.set(path, content);
        entries.push({ path, blobSha: await scm.createBlob(content) });
      }
      parentTree = await scm.createTree(parentTree, entries);
      parentSha = await scm.createCommit(
        commitMessageWithTrailers(r, {
          runId: input.runId,
          baseSha: input.headSha,
          engineVersion: input.engineVersion,
        }),
        parentTree,
        parentSha,
      );
    }
    const tipSha = parentSha;
    const unchanged =
      owner.kind === 'engine' && owner.treeSha === parentTree && existingPr !== null;
    if (!unchanged) {
      if (owner.kind === 'engine') await scm.forceUpdateBranch(branch, tipSha);
      else await scm.createBranch(branch, tipSha);
    }
    const effectiveTip = unchanged ? owner.tipSha : tipSha;
    let published: RemediationPublication;
    if (existingPr) {
      await scm.updatePullRequest(existingPr.number, { title: input.title, body: input.body });
      published = {
        status: unchanged ? 'unchanged' : 'updated',
        pullRequest: existingPr.number,
        pullRequestUrl: existingPr.url,
        branch,
        tipSha: effectiveTip,
      };
    } else {
      const created = await scm.createPullRequest({
        title: input.title,
        head: branch,
        base: input.headRef,
        body: input.body,
      });
      published = {
        status: 'created',
        pullRequest: created.number,
        pullRequestUrl: created.url,
        branch,
        tipSha: effectiveTip,
      };
    }
    // A close while this job was writing: its cleanup may have found nothing to remove yet (ADR-029).
    const after = await scm.getPullRequest(input.prNumber);
    if (after.state !== 'open') {
      await cleanupRemediation(scm, input.prNumber, closedOriginalComment(input.prNumber));
      return skipped(
        'PUBLISH_SKIPPED_PR_CLOSED',
        `The pull request was ${after.state} while the fixes were being published; they were withdrawn.`,
        branch,
      );
    }
    return published;
  } catch (e) {
    if (e instanceof GitHubApiError && BLOCK_STATUSES.has(e.status) && e.status !== 404) {
      return blocked(e.apiMessage || `HTTP ${e.status}`, branch);
    }
    throw e;
  }
}

/** Number of the original pull request a remediation branch belongs to. */
export function originalPullRequest(branch: string): number | undefined {
  const m = /^remediation-engine\/pr-(\d+)$/.exec(branch);
  return m ? Number(m[1]) : undefined;
}

/** A fix and the commit that carries it. */
export interface FixCommit {
  readonly fix: PublishedFix;
  readonly sha: string;
  readonly parentSha: string | undefined;
  readonly message: string;
}

/** The commits of a remediation pull request that carry a fix, and how many others it has. */
export async function fixCommits(
  scm: Pick<ScmPort, 'listPullRequestCommits'>,
  prNumber: number,
): Promise<{ commits: FixCommit[]; foreignCommits: number }> {
  const all = await scm.listPullRequestCommits(prNumber);
  const own = all.filter(isEngineCommit);
  return {
    foreignCommits: all.length - own.length,
    commits: own.map(({ sha, parents, message }) => ({
      fix: fixOf(message),
      sha,
      parentSha: parents?.[0],
      message,
    })),
  };
}

/** The fixes a remediation pull request carries, read from the trailers of its commits. */
export async function publishedFixes(
  scm: Pick<ScmPort, 'listPullRequestCommits'>,
  prNumber: number,
): Promise<{ fixes: PublishedFix[]; foreignCommits: number }> {
  const { commits, foreignCommits } = await fixCommits(scm, prNumber);
  return { fixes: commits.map((c) => c.fix), foreignCommits };
}

function fixOf(message: string): PublishedFix {
  const t = parseTrailers(message);
  const model = t[TRAILER_MODEL];
  const prompt = t[TRAILER_PROMPT];
  return {
    remediatorId: message.startsWith('fix(deps)') ? 'npm-dependency' : 'sqli-parameterize',
    findingIds: trailerValues(message, TRAILER_FINDING_ID),
    runId: t[TRAILER_RUN_ID] as string,
    engineVersion: t[TRAILER_ENGINE_VERSION] ?? '',
    ...(model ? { model } : {}),
    ...(prompt ? { promptTemplateVersion: prompt } : {}),
  };
}

/** Comment left on the remediation pull request when the original one ends. */
export const closedOriginalComment = (prNumber: number): string =>
  `Closing this pull request because #${prNumber} was closed.`;

/**
 * Closes the remediation pull request and deletes its branch when the original pull request is
 * closed (S12). A branch with foreign commits is kept and reported.
 */
export async function cleanupRemediation(
  scm: ScmPort,
  prNumber: number,
  comment: string,
): Promise<RemediationPublication> {
  const branch = remediationBranch(prNumber);
  const owner = await inspectBranch(scm, branch);
  const pr = await scm.findOpenPullRequest(branch);
  if (!pr && owner.kind === 'absent') return { status: 'none' };
  if (pr) {
    await scm.createComment(pr.number, comment);
    await scm.updatePullRequest(pr.number, { state: 'closed' });
  }
  if (owner.kind === 'foreign') {
    return {
      status: 'closed',
      code: 'PUBLISH_SKIPPED_FOREIGN_COMMITS',
      detail: `${owner.detail} The branch was kept.`,
      branch,
      ...(pr ? { pullRequest: pr.number } : {}),
    };
  }
  if (owner.kind === 'engine') await scm.deleteBranch(branch);
  return { status: 'closed', branch, ...(pr ? { pullRequest: pr.number } : {}) };
}

export interface LeftoverInput {
  readonly scm: ScmPort;
  /** The pull request of this run, whose branch is not looked at. */
  readonly currentPr: number;
  /** Only what belongs to pull requests closed before this moment is removed. */
  readonly closedBefore: Date;
  /** Original pull requests to look up at most, starting at a position that changes every run. */
  readonly maxLookups: number;
  readonly start: number;
  /** A branch that could not be handled; the others still are. */
  readonly onError: (branch: string, message: string) => void;
}

/** What was removed of one closed pull request. */
export interface Leftover {
  readonly originalPullRequest: number;
  /** The remediation pull request that was still open. */
  readonly pullRequest?: number;
  readonly branchDeleted: boolean;
}

/**
 * Removes the remediation branches, and their open pull requests, of pull requests that ended
 * without GitHub starting their cleanup (ADR-044). It is stricter than the cleanup itself, because
 * nobody is waiting for it: anything a person has touched is left alone, pull request included.
 */
export async function removeLeftovers(input: LeftoverInput): Promise<Leftover[]> {
  const { scm } = input;
  const branches = (await scm.listBranches(BRANCH_PREFIX))
    .map((branch) => ({ branch, original: originalPullRequest(branch) }))
    .filter(
      (b): b is { branch: string; original: number } =>
        b.original !== undefined &&
        b.original !== input.currentPr &&
        b.branch === remediationBranch(b.original),
    );
  const start = branches.length > input.maxLookups ? input.start % branches.length : 0;
  const turn = [...branches.slice(start), ...branches.slice(0, start)].slice(0, input.maxLookups);
  const removed: Leftover[] = [];
  for (const { branch, original } of turn) {
    try {
      const leftover = await removeLeftover(input, branch, original);
      if (leftover) removed.push(leftover);
    } catch (e) {
      input.onError(branch, toErrorMessage(e));
      if (e instanceof RequestLimitError) break;
    }
  }
  return removed;
}

async function removeLeftover(
  { scm, closedBefore }: LeftoverInput,
  branch: string,
  originalPr: number,
): Promise<Leftover | undefined> {
  const original = await scm.getPullRequest(originalPr);
  // Its own cleanup may still be on its way: that one also records how the fixes ended.
  if (original.state === 'open' || !original.closedAt) return undefined;
  if (new Date(original.closedAt) >= closedBefore) return undefined;
  if ((await inspectBranch(scm, branch)).kind !== 'engine') return undefined;
  const pr = await scm.findOpenPullRequest(branch);
  // Someone pointed it at another branch to merge the fixes there.
  if (pr && pr.baseRef !== original.headRef) return undefined;
  if (pr) {
    await scm.createComment(pr.number, closedOriginalComment(originalPr));
    await scm.updatePullRequest(pr.number, { state: 'closed' });
  }
  await scm.deleteBranch(branch);
  // A rule of the repository can keep the branch.
  const branchDeleted = (await scm.getBranchSha(branch)) === null;
  if (!pr && !branchDeleted) return undefined;
  return {
    originalPullRequest: originalPr,
    ...(pr ? { pullRequest: pr.number } : {}),
    branchDeleted,
  };
}
