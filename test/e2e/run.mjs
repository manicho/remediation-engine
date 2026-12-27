// Drives the acceptance repository: `node test/e2e/run.mjs <setup|run|cleanup> [options]`.
//   setup   --engine-ref <ref>         create (if needed) and seed the acceptance repository
//   run     [S1 S5 ...] [--keep]       open one pull request per scenario and verify the outcome
//           [--jobs <n>]               scenarios at the same time (default 1)
// Environment: E2E_REPO (default manicho/remediation-engine-e2e), E2E_FORK_OWNER (for S6).
// S6 and S28 (a real Dependabot pull request) run only when named.
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { api, apiWithBody, gh, noreplyIdentity, sleep } from './lib.mjs';
import { MARKER, WITHDRAWN, buildScenarios } from './scenarios.mjs';
import { assertSchema } from '../../src/shared/index.ts';

const REPO = process.env.E2E_REPO ?? 'manicho/remediation-engine-e2e';
const SEED = join(import.meta.dirname, 'seed');
const WORKFLOW_NAME = 'Remediation Engine';
const log = (m) => console.log(m);

const [command = 'run', ...rest] = process.argv.slice(2);
const flag = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i === -1 ? undefined : rest[i + 1];
};
const positional = rest.filter((a, i) => !a.startsWith('--') && !rest[i - 1]?.startsWith('--'));

function seedFiles(engineRef) {
  const out = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(SEED, p)] = readFileSync(p, 'utf8').replaceAll('__ENGINE_REF__', engineRef);
    }
  };
  walk(SEED);
  return out;
}

function upsertFile(repo, branch, path, content, message, identity) {
  let sha;
  try {
    sha = api(`repos/${repo}/contents/${encodeURI(path)}?ref=${encodeURIComponent(branch)}`).sha;
  } catch {
    sha = undefined;
  }
  apiWithBody('PUT', `repos/${repo}/contents/${encodeURI(path)}`, {
    message: `${message}\n\nSigned-off-by: ${identity.name} <${identity.email}>`,
    content: Buffer.from(content).toString('base64'),
    branch,
    author: { name: identity.name, email: identity.email },
    committer: { name: identity.name, email: identity.email },
    ...(sha ? { sha } : {}),
  });
}

function setup() {
  const engineRef = flag('engine-ref');
  if (!engineRef) throw new Error('--engine-ref is required');
  const identity = noreplyIdentity();
  const exists = gh(['api', `repos/${REPO}`], { allowFailure: true });
  if (!exists) {
    gh([
      'repo',
      'create',
      REPO,
      '--public',
      '--add-readme',
      '--description',
      'Acceptance fixture for Remediation Engine (generated; contains no code of its own).',
    ]);
    log(`Created ${REPO}`);
  }
  // Secret scanning and push protection, enabled through the API.
  gh(['api', '--method', 'PATCH', `repos/${REPO}`, '--input', '-'], {
    input: JSON.stringify({
      security_and_analysis: {
        secret_scanning: { status: 'enabled' },
        secret_scanning_push_protection: { status: 'enabled' },
      },
      allow_squash_merge: true,
      allow_merge_commit: false,
      allow_rebase_merge: false,
      delete_branch_on_merge: true,
    }),
  });
  // The second pull request is opened by the workflow token: allow Actions to create pull requests.
  apiWithBody('PUT', `repos/${REPO}/actions/permissions/workflow`, {
    default_workflow_permissions: 'read',
    can_approve_pull_request_reviews: true,
  });
  const branch = api(`repos/${REPO}`).default_branch;
  for (const [path, content] of Object.entries(seedFiles(engineRef))) {
    upsertFile(REPO, branch, path, content, `chore: seed ${path}`, identity);
  }
  gh([
    'label',
    'create',
    'remediation-engine:skip',
    '-R',
    REPO,
    '--description',
    'Make Remediation Engine skip this pull request',
    '--color',
    'ededed',
    '--force',
  ]);
  const s = api(`repos/${REPO}`).security_and_analysis;
  log(
    `Seeded ${REPO} (engine ref ${engineRef}). push protection: ${s?.secret_scanning_push_protection?.status}, secret scanning: ${s?.secret_scanning?.status}`,
  );
}

async function waitForRun(headSha, repo = REPO, timeoutMs = 20 * 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const runs = api(
      `repos/${repo}/actions/runs?head_sha=${headSha}&event=pull_request&per_page=20`,
    )
      .workflow_runs.filter((r) => r.name === WORKFLOW_NAME)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const done = runs.find((r) => r.status === 'completed' && r.conclusion !== 'cancelled');
    if (done && !runs.some((r) => r.status !== 'completed')) return done;
    await sleep(10_000);
  }
  throw new Error(`Timed out waiting for the workflow run of ${headSha}`);
}

function runFacts(run) {
  const jobs = api(`repos/${REPO}/actions/runs/${run.id}/jobs?per_page=50`).jobs;
  const perJob = jobs
    .filter((j) => j.started_at && j.completed_at && j.conclusion !== 'skipped')
    .map((j) => ({
      name: j.name,
      conclusion: j.conclusion,
      seconds: (new Date(j.completed_at) - new Date(j.started_at)) / 1000,
    }));
  return {
    wallSeconds: (new Date(run.updated_at) - new Date(run.run_started_at)) / 1000,
    jobs: perJob,
    billableMinutes: perJob.reduce((s, j) => s + Math.max(1, Math.ceil(j.seconds / 60)), 0),
  };
}

/**
 * `gh` for what a run left behind. Returns null when there is nothing, which some scenarios expect.
 * Any other error stops the scenario: an unread log must not pass for one without secrets.
 */
function ghRunOutput(args) {
  try {
    return gh(args);
  } catch (e) {
    if (/no valid artifacts found|no artifact matches|log not found/.test(e.message)) return null;
    throw e;
  }
}

function downloadRecord(run) {
  const dir = mkdtempSync(join(tmpdir(), 're-e2e-'));
  const pattern = `remediation-engine-*-${run.id}-${run.run_attempt ?? 1}`;
  const args = ['run', 'download', String(run.id), '-R', REPO, '-p', pattern, '-D', dir];
  if (ghRunOutput(args) === null) return {};
  const read = (name) => {
    const found = [];
    const walk = (d) =>
      readdirSync(d).forEach((n) =>
        statSync(join(d, n)).isDirectory()
          ? walk(join(d, n))
          : n === name && found.push(join(d, n)),
      );
    walk(dir);
    return found[0] ? JSON.parse(readFileSync(found[0], 'utf8')) : undefined;
  };
  return {
    record: read('remediation-run.json'),
    analysis: read('analysis.json'),
    outcome: read('remediation-outcome.json'),
    fixStates: read('remediation-fix-states.json'),
  };
}

/** Creates a fork of the acceptance repository owned by another account or organization (S6). */
async function createFork(owner) {
  // GitHub allows one fork of a repository per owner; reuse it (and sync it) when it exists.
  const existing = api(`repos/${REPO}/forks?per_page=100`).find((f) => f.owner.login === owner);
  if (existing) {
    gh(
      [
        'api',
        '--method',
        'POST',
        `repos/${existing.full_name}/merge-upstream`,
        '-f',
        'branch=main',
      ],
      { allowFailure: true },
    );
    return existing.full_name;
  }
  const name = `${REPO.split('/')[1]}-fork`;
  gh([
    'api',
    '--method',
    'POST',
    `repos/${REPO}/forks`,
    '-f',
    `organization=${owner}`,
    '-f',
    `name=${name}`,
    '-F',
    'default_branch_only=true',
  ]);
  for (let i = 0; i < 30; i++) {
    if (gh(['api', `repos/${owner}/${name}/branches/main`], { allowFailure: true }))
      return `${owner}/${name}`;
    await sleep(5000);
  }
  throw new Error('The fork did not become ready in time');
}

const remediationBranch = (n) => `remediation-engine/pr-${n}`;
const remediationBranchExists = (n) =>
  gh(['api', `repos/${REPO}/git/ref/heads/${remediationBranch(n)}`], { allowFailure: true }) !==
  null;
/** Tries to close the pull request inside the window of S38 before giving up. */
const CLOSE_ATTEMPTS = 4;

/** Facts the scenarios assert on: engine comment, run record, and the second pull request. */
function collect(run, { prNumber, headBranch, headSha }) {
  const { record } = downloadRecord(run);
  const comments = api(`repos/${REPO}/issues/${prNumber}/comments?per_page=100`).filter((c) =>
    c.body.includes(MARKER),
  );
  const logs = ghRunOutput(['run', 'view', String(run.id), '-R', REPO, '--log']) ?? '';
  const owner = REPO.split('/')[0];
  const rem = api(
    `repos/${REPO}/pulls?state=all&head=${owner}:${encodeURIComponent(remediationBranch(prNumber))}`,
  )[0];
  const out = {
    comment: comments[0]?.body,
    comments,
    record,
    logs,
    summaryText: record ? JSON.stringify(record) : '',
    headBranch,
    headSha,
    remediationPr: undefined,
    remediationBranchExists: remediationBranchExists(prNumber),
  };
  if (rem) {
    const commits = api(`repos/${REPO}/pulls/${rem.number}/commits?per_page=100`);
    out.remediationPr = {
      number: rem.number,
      state: rem.state,
      user: { login: rem.user.login, type: rem.user.type },
      base: rem.base.ref,
      body: rem.body,
      files: api(`repos/${REPO}/pulls/${rem.number}/files?per_page=100`).map((f) => f.filename),
    };
    out.remediationCommits = commits.map((c) => c.commit.message);
    out.remediationRootParent = commits[0]?.parents[0]?.sha;
    out.remediationTip = commits.at(-1)?.sha;
  }
  return out;
}

function baseFailures(run, ctx, def = {}) {
  const failures = [];
  // The engine must fail closed on forged artifacts: no record, a failed run (S27).
  if (def.expectFailure) {
    if (run.conclusion !== 'failure') {
      failures.push(`FAILED: workflow conclusion is ${run.conclusion}, expected failure`);
    }
    return failures;
  }
  if (run.conclusion !== 'success')
    failures.push(`FAILED: workflow conclusion is ${run.conclusion}`);
  if (ctx.record) {
    try {
      assertSchema('remediation-run', ctx.record);
    } catch (e) {
      failures.push(`FAILED: remediation-run.json invalid: ${e.message}`);
    }
  } else failures.push('FAILED: remediation-run.json artifact missing');
  return failures;
}

/** Waits for a specific attempt of a workflow run to complete. */
async function waitForAttempt(runId, attempt, timeoutMs = 20 * 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const raw = gh(['api', `repos/${REPO}/actions/runs/${runId}/attempts/${attempt}`], {
      allowFailure: true,
    });
    const r = raw ? JSON.parse(raw) : null;
    if (r?.status === 'completed') return r;
    await sleep(10_000);
  }
  throw new Error(`Timed out waiting for attempt ${attempt} of run ${runId}`);
}

async function rerun(run, attempt) {
  gh(['api', '--method', 'POST', `repos/${REPO}/actions/runs/${run.id}/rerun`]);
  return waitForAttempt(run.id, attempt);
}

/**
 * Repeats one job, with those that need it, as "Re-run failed jobs" does: the rest keep the
 * artifacts of the first attempt. Nothing may be duplicated.
 */
async function partialRerunFlow(run, base0, first) {
  const failures = [];
  for (const [i, name] of ['Verify (dynamic)', 'Publish'].entries()) {
    const { jobs } = api(`repos/${REPO}/actions/runs/${run.id}/jobs?per_page=50`);
    const job = jobs.find((j) => j.name.endsWith(name));
    if (!job) {
      failures.push(`FAILED: the run has no job "${name}" (${jobs.map((j) => j.name).join(', ')})`);
      continue;
    }
    gh(['api', '--method', 'POST', `repos/${REPO}/actions/jobs/${job.id}/rerun`]);
    const again = await waitForAttempt(run.id, i + 2);
    const facts = collect(again, base0);
    const must = (ok, what) => ok || failures.push(`FAILED: ${name} repeated: ${what}`);
    failures.push(...baseFailures(again, facts).map((f) => `${name} repeated: ${f}`));
    must(facts.comments.length === 1, 'still exactly one engine comment');
    must(
      facts.remediationPr?.number === first.remediationPr?.number,
      'the same second pull request is reused',
    );
    must(facts.remediationTip === first.remediationTip, 'the remediation branch is unchanged');
    must(
      JSON.stringify(facts.record?.combinedVerification.map((v) => v.reasonCode)) ===
        JSON.stringify(first.record?.combinedVerification.map((v) => v.reasonCode)),
      'the dynamic results are still there',
    );
  }
  return failures;
}

/** Re-running the same run must not duplicate the PR or the comment; a manual commit is kept. */
async function idempotencyFlow(run, base0, first, identity) {
  const failures = [];
  const firstRun = await rerun(run, 2);
  const second = collect(firstRun, base0);
  failures.push(...baseFailures(firstRun, second));
  const must = (ok, what) => ok || failures.push(`FAILED: ${what}`);
  must(second.comments.length === 1, 're-run: still exactly one engine comment');
  must(
    second.remediationPr?.number === first.remediationPr?.number,
    're-run: the same second pull request is reused',
  );
  must(
    second.remediationTip === first.remediationTip,
    're-run: the remediation branch is unchanged',
  );

  // A person pushes to the remediation branch: the engine must never overwrite it.
  const branch = remediationBranch(base0.prNumber);
  upsertFile(REPO, branch, 'MANUAL.md', 'manual change\n', 'docs: manual change', identity);
  const manualTip = api(`repos/${REPO}/git/ref/heads/${branch}`).object.sha;
  const thirdRun = await rerun(run, 3);
  const third = collect(thirdRun, base0);
  failures.push(...baseFailures(thirdRun, third));
  const tipNow = api(`repos/${REPO}/git/ref/heads/${branch}`).object.sha;
  must(tipNow === manualTip, 'a manual commit on the remediation branch is not overwritten');
  must(third.comments.length === 1, 'manual commit: still exactly one engine comment');
  must(
    third.record?.publication?.remediation?.code === 'PUBLISH_SKIPPED_FOREIGN_COMMITS',
    'manual commit: the run records PUBLISH_SKIPPED_FOREIGN_COMMITS',
  );
  return failures;
}

/** The run a `closed` event started after `since` for the pull request whose head is `sha`. */
async function cleanupRunOf(sha, since) {
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await sleep(10_000);
    const done = api(`repos/${REPO}/actions/runs?head_sha=${sha}&event=pull_request&per_page=20`)
      .workflow_runs.filter(
        (r) => r.name === WORKFLOW_NAME && new Date(r.created_at).getTime() >= since,
      )
      .find((r) => r.status === 'completed');
    if (done) return done;
  }
  return undefined;
}

/** Whether the run recorded how the second pull request ended, and as expected. */
function outcomeFailures(run, expected) {
  const { outcome } = downloadRecord(run);
  if (!outcome) return ['FAILED: the outcome of the second pull request is not recorded'];
  try {
    assertSchema('remediation-outcome', outcome);
  } catch (e) {
    return [`FAILED: remediation-outcome.json invalid: ${e.message}`];
  }
  return Object.entries(expected)
    .filter(([k, v]) => outcome[k] !== v)
    .map(([k, v]) => `FAILED: outcome.${k} is ${outcome[k]}, expected ${v}`);
}

/** The repository's own checks run on the pull request of the App without anybody's approval. */
async function appFlow(base0, ctx) {
  if (!ctx.remediationTip) return ['FAILED: there is no second pull request'];
  const deadline = Date.now() + 10 * 60_000;
  let ci;
  while (Date.now() < deadline && ci?.status !== 'completed') {
    await sleep(10_000);
    ci = api(
      `repos/${REPO}/actions/runs?head_sha=${ctx.remediationTip}&event=pull_request&per_page=20`,
    ).workflow_runs.find((r) => r.name === 'CI');
  }
  if (ci?.conclusion !== 'success') {
    return [
      `FAILED: the CI of the second pull request is ${ci?.conclusion ?? ci?.status ?? 'missing'}`,
    ];
  }
  log(`S18: CI of the second pull request: ${ci.html_url}`);
  return closeFlow(base0, ctx);
}

/** A person merges the second pull request: its outcome must be recorded. */
async function mergeSecond(id, base0, ctx) {
  const n = ctx.remediationPr?.number;
  if (!n) return { failures: ['FAILED: there is no second pull request to merge'] };
  const t0 = Date.now() - 5000;
  apiWithBody('PUT', `repos/${REPO}/pulls/${n}/merge`, { merge_method: 'squash' });
  const done = await cleanupRunOf(ctx.remediationTip, t0);
  if (!done) return { failures: ['FAILED: merging the second pull request started no run'] };
  if (done.conclusion !== 'success') {
    return { failures: [`FAILED: the run of the merge is ${done.conclusion} (${done.html_url})`] };
  }
  log(`${id}: merge recorded by ${done.html_url}`);
  const failures = outcomeFailures(done, {
    originalPullRequest: base0.prNumber,
    remediationPullRequest: n,
    outcome: 'merged',
    endedBy: 'remediation-pull-request',
    foreignCommits: 0,
  });
  return { failures, done };
}

/** S16: the record of a merge also names the model of each fix. */
async function mergeFlow(id, base0, ctx) {
  const { failures, done } = await mergeSecond(id, base0, ctx);
  if (
    done &&
    !downloadRecord(done).outcome?.fixes.every((f) => f.model?.startsWith('claude-opus-'))
  ) {
    failures.push('FAILED: the outcome names the model of each fix');
  }
  return failures;
}

/** What `git revert` leaves: a new commit on `branch` with the files of an earlier one. */
function restore(branch, sha, message, identity) {
  const parent = api(`repos/${REPO}/git/ref/heads/${branch}`).object.sha;
  const person = { name: identity.name, email: identity.email };
  const commit = apiWithBody('POST', `repos/${REPO}/git/commits`, {
    message: `${message}\n\nSigned-off-by: ${person.name} <${person.email}>`,
    tree: api(`repos/${REPO}/git/commits/${sha}`).tree.sha,
    parents: [parent],
    author: person,
    committer: person,
  });
  apiWithBody('PATCH', `repos/${REPO}/git/refs/heads/${branch}`, { sha: commit.sha });
  return commit.sha;
}

/**
 * S35-S37 (ADR-043): a person merges the fixes, maybe reverts them, and ends the original pull
 * request. The engine records what became of the fixes and, if it had proposed them again, that the
 * new pull request was closed.
 */
async function fixStateFlow(id, def, base0, ctx, identity) {
  const { failures, done } = await mergeSecond(id, base0, ctx);
  if (!done) return failures;
  const must = (ok, what) => ok || failures.push(`FAILED: ${what}`);
  const reverted = def.fixState === 'reverted';
  const headSha = reverted
    ? restore(base0.headBranch, base0.headSha, `test(e2e): ${id} revert the fixes`, identity)
    : api(`repos/${REPO}/git/ref/heads/${base0.headBranch}`).object.sha;
  const run = await waitForRun(headSha);
  const base1 = { ...base0, headSha };
  const next = collect(run, base1);
  failures.push(...baseFailures(run, next));
  const again = next.remediationPr?.number;
  if (reverted) {
    must(
      again !== ctx.remediationPr.number && next.remediationPr?.state === 'open',
      'the engine proposes the reverted fixes again',
    );
  } else must(again === ctx.remediationPr.number, 'there is nothing left to fix');

  const t0 = Date.now() - 5000;
  gh(['api', '--method', 'PATCH', `repos/${REPO}/pulls/${base0.prNumber}`, '-f', 'state=closed']);
  const cleanup = await cleanupRunOf(headSha, t0);
  if (!cleanup) return [...failures, 'FAILED: the cleanup run did not complete'];
  must(cleanup.conclusion === 'success', `the cleanup succeeds (got: ${cleanup.conclusion})`);
  log(`${id}: state of the fixes recorded by ${cleanup.html_url}`);
  const { outcome, fixStates } = downloadRecord(cleanup);
  if (reverted) {
    failures.push(
      ...outcomeFailures(cleanup, {
        originalPullRequest: base0.prNumber,
        remediationPullRequest: again,
        outcome: 'closed',
        endedBy: 'original-pull-request',
      }),
    );
  } else must(outcome === undefined, 'no closing is recorded: no second pull request was open');
  if (!fixStates) return [...failures, 'FAILED: the state of the merged fixes is not recorded'];
  try {
    assertSchema('remediation-fix-states', fixStates);
  } catch (e) {
    failures.push(`FAILED: remediation-fix-states.json invalid: ${e.message}`);
  }
  must(
    fixStates.complete &&
      fixStates.originalPullRequest === base0.prNumber &&
      fixStates.originalOutcome === 'closed' &&
      fixStates.headSha === headSha,
    `the record is about this pull request (got: ${JSON.stringify(fixStates)})`,
  );
  const fixes = fixStates.fixes.map((f) => `#${f.remediationPullRequest} ${f.state}`);
  const expected = ctx.remediationCommits.map(() => `#${ctx.remediationPr.number} ${def.fixState}`);
  must(fixes.join() === expected.join(), `the fixes are ${def.fixState} (got: ${fixes.join()})`);
  return failures;
}

/** Closing the original pull request removes the second one and its branch. */
async function closeFlow(base0, ctx) {
  const failures = [];
  const t0 = Date.now() - 5000;
  gh(['api', '--method', 'PATCH', `repos/${REPO}/pulls/${base0.prNumber}`, '-f', 'state=closed']);
  const done = await cleanupRunOf(base0.headSha, t0);
  if (!done) return ['FAILED: the cleanup run did not complete'];
  if (done.conclusion !== 'success')
    failures.push(`FAILED: cleanup conclusion is ${done.conclusion}`);
  const rem = ctx.remediationPr && api(`repos/${REPO}/pulls/${ctx.remediationPr.number}`);
  failures.push(
    ...outcomeFailures(done, {
      originalPullRequest: base0.prNumber,
      remediationPullRequest: ctx.remediationPr?.number,
      outcome: 'closed',
      endedBy: 'original-pull-request',
    }),
  );
  ctx.closed = {
    secondPrState: rem?.state,
    branchDeleted: !remediationBranchExists(base0.prNumber),
  };
  failures.push(...closeChecks(ctx));
  return failures;
}

/** How long the engine waits before it removes what a closed pull request left (ADR-044). */
const LEFTOVER_GRACE_MS = 10 * 60_000;

/**
 * S39 (ADR-044): GitHub starts no run for a pull request closed with a conflict, so nothing cleans
 * up. A later run, of another pull request, must do it. A base branch that merely changed would not
 * do: any lookup of the pull request, also by the engine, makes GitHub start the run again.
 */
async function leftoversFlow(id, base0, ctx, { base, created, identity }) {
  const second = ctx.remediationPr?.number;
  if (!second) return ['FAILED: there is no second pull request to leave behind'];
  const failures = [];
  const must = (ok, what) => ok || failures.push(`FAILED: ${what}`);
  const fix = () => api(`repos/${REPO}/pulls/${second}`);
  const touch = (branch, file) =>
    upsertFile(REPO, branch, file, `${id}\n`, `test(e2e): ${id} change ${branch}`, identity);

  touch(base, 'src/base.txt');
  await sleep(20_000); // GitHub sees the conflict.
  const closedAt = Date.now();
  gh(['api', '--method', 'PATCH', `repos/${REPO}/pulls/${base0.prNumber}`, '-f', 'state=closed']);
  await sleep(LEFTOVER_GRACE_MS + 30_000);
  const runs = api(
    `repos/${REPO}/actions/runs?head_sha=${base0.headSha}&event=pull_request&per_page=20`,
  ).workflow_runs.filter((r) => new Date(r.created_at).getTime() >= closedAt - 5000);
  if (runs.length > 0) return ['NOT PROVEN: GitHub did start the cleanup of the pull request'];
  // The runs of other scenarios clean up too, so it may be gone before the next one starts.
  if (fix().state === 'open') log(`${id}: #${second} was left behind by #${base0.prNumber}`);

  const head = `${base0.headBranch}-next`;
  const from = api(`repos/${REPO}/git/ref/heads/${base}`).object.sha;
  apiWithBody('POST', `repos/${REPO}/git/refs`, { ref: `refs/heads/${head}`, sha: from });
  created.branches.push(head);
  touch(head, 'src/next.txt');
  const next = apiWithBody('POST', `repos/${REPO}/pulls`, {
    title: `test(e2e): scenario ${id} - the pull request after it`,
    head,
    base,
    body: `Automated acceptance scenario ${id}.`,
  });
  created.others.push(next.number);
  const run = await waitForRun(api(`repos/${REPO}/git/ref/heads/${head}`).object.sha);
  log(`${id}: next pull request #${next.number}, ${run.html_url}`);
  must(run.conclusion === 'success', `the next run succeeds (got: ${run.conclusion})`);
  const after = fix();
  must(after.state === 'closed', 'the second pull request is closed');
  must(
    after.closed_at && new Date(after.closed_at) - closedAt >= LEFTOVER_GRACE_MS,
    'it is closed only after the wait',
  );
  must(!remediationBranchExists(base0.prNumber), 'the remediation branch is deleted');
  const why = api(`repos/${REPO}/issues/${second}/comments`).map((c) => c.body);
  must(
    why.includes(`Closing this pull request because #${base0.prNumber} was closed.`),
    'a comment says why it is closed',
  );
  return failures;
}

const closeChecks = (ctx) => {
  const f = [];
  if (ctx.closed.secondPrState !== 'closed') f.push('FAILED: the second pull request is closed');
  if (!ctx.closed.branchDeleted) f.push('FAILED: the remediation branch is deleted');
  return f;
};

/** Waits until a run reaches verification, when publish is the next job, and returns its id. */
async function waitForVerification(headSha, since = 0) {
  const deadline = Date.now() + 8 * 60_000;
  while (Date.now() < deadline) {
    const run = api(
      `repos/${REPO}/actions/runs?head_sha=${headSha}&event=pull_request&per_page=5`,
    ).workflow_runs.find((r) => new Date(r.created_at).getTime() >= since);
    if (run) {
      const jobs = api(`repos/${REPO}/actions/runs/${run.id}/jobs?per_page=50`).jobs;
      if (jobs.some((j) => /Verify/.test(j.name) && j.status !== 'queued')) return run.id;
    }
    await sleep(3000);
  }
  throw new Error(`Timed out waiting for the verification of ${headSha}`);
}

/** Waits until `publish` starts writing in a run: its step runs, or its branch already exists. */
async function waitForPublication(runId, prNumber) {
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    const { jobs } = api(`repos/${REPO}/actions/runs/${runId}/jobs?per_page=50`);
    const job = jobs.find((j) => /Publish$/.test(j.name));
    const step = job?.steps?.find((s) => s.name === 'Publish');
    if (step && step.status !== 'queued' && step.status !== 'pending') return;
    if (job?.status === 'completed' || remediationBranchExists(prNumber)) return;
    await sleep(job?.status === 'in_progress' ? 300 : 2000);
  }
  throw new Error(`Timed out waiting for the publication of run ${runId}`);
}

/**
 * S38 (ADR-029): closes the pull request while `publish` writes. The window lasts seconds and
 * GitHub reports the steps late, so a close that misses it is repeated by reopening the pull
 * request, which starts another run. Returns the last run it closed the pull request in.
 */
async function closeDuringPublish(id, { prNumber, headSha }) {
  const pulls = `repos/${REPO}/pulls/${prNumber}`;
  let since = 0;
  for (let attempt = 1; ; attempt++) {
    const runId = await waitForVerification(headSha, since);
    await waitForPublication(runId, prNumber);
    const closedAt = Date.now();
    gh(['api', '--method', 'PATCH', pulls, '-f', 'state=closed']);
    const run = await waitForAttempt(runId, 1);
    const { detail, status } = downloadRecord(run).record?.publication.remediation ?? {};
    log(`${id}: closed #${prNumber} during run ${runId}: ${detail ?? status}`);
    const cleanup = await cleanupRunOf(headSha, closedAt - 5000);
    if (WITHDRAWN.test(detail ?? '') || attempt === CLOSE_ATTEMPTS) return { runId, cleanup };
    since = Date.now() - 5000;
    gh(['api', '--method', 'PATCH', pulls, '-f', 'state=open']);
  }
}

/** S8: pushes a new commit to the pull request while the first run is in flight. */
async function pushDuringRun(id, headRepo, head, oldSha, identity, stamp) {
  await waitForVerification(oldSha);
  upsertFile(
    headRepo,
    head,
    'src/touch.txt',
    `${stamp}\n`,
    `test(e2e): ${id} push during the run`,
    identity,
  );
  const sha = api(`repos/${headRepo}/git/ref/heads/${head}`).object.sha;
  log(`${id}: pushed ${sha.slice(0, 7)} during the first run`);
  return sha;
}

/** Closes every pull request and deletes every branch a scenario created. */
function cleanUp({ pr, head, branches, fork, files = [], others = [] }) {
  // Files a scenario wrote on the default branch, such as the configuration of Dependabot.
  for (const { path, branch, identity } of files) {
    const meta = gh(['api', `repos/${REPO}/contents/${path}?ref=${encodeURIComponent(branch)}`], {
      allowFailure: true,
    });
    if (!meta) continue;
    const body = {
      message: `test(e2e): remove ${path}\n\nSigned-off-by: ${identity.name} <${identity.email}>`,
      sha: JSON.parse(meta).sha,
      branch,
      author: { name: identity.name, email: identity.email },
      committer: { name: identity.name, email: identity.email },
    };
    gh(['api', '--method', 'DELETE', `repos/${REPO}/contents/${path}`, '--input', '-'], {
      input: JSON.stringify(body),
      allowFailure: true,
    });
  }
  const close = (n) =>
    gh(['api', '--method', 'PATCH', `repos/${REPO}/pulls/${n}`, '-f', 'state=closed'], {
      allowFailure: true,
    });
  const drop = (repo, branch) =>
    gh(['api', '--method', 'DELETE', `repos/${repo}/git/refs/heads/${branch}`], {
      allowFailure: true,
    });
  for (const n of others) close(n);
  if (pr) {
    close(pr);
    const owner = REPO.split('/')[0];
    const second = gh(
      [
        'api',
        `repos/${REPO}/pulls?state=open&head=${owner}:${encodeURIComponent(remediationBranch(pr))}`,
      ],
      { allowFailure: true },
    );
    for (const p of JSON.parse(second || '[]')) close(p.number);
    drop(REPO, remediationBranch(pr));
  }
  for (const b of branches) drop(REPO, b);
  // The fork is kept for reuse (deleting a repository needs the delete_repo scope, which this
  // tool does not request); only the temporary branch is removed.
  if (fork && head) drop(fork, head);
}

async function runScenario(id, def, identity, token) {
  const stamp = Date.now().toString(36);
  const main = api(`repos/${REPO}`).default_branch;
  const mainSha = api(`repos/${REPO}/git/ref/heads/${main}`).object.sha;
  const created = { branches: [], pr: null, fork: null, head: null, files: [], others: [] };
  try {
    if (def.flow === 'dependabot') {
      return await dependabotExercise(id, def, identity, { stamp, main, mainSha, created });
    }
    if (def.improve) return await improveExercise(id, def, created);
    return await exercise(id, def, identity, token, { stamp, main, mainSha, created });
  } finally {
    // Also when the scenario throws: no pull request or branch is left behind.
    if (!rest.includes('--keep')) cleanUp(created);
  }
}

/** The engine commit the acceptance repository is seeded with. */
function seededEngineRef() {
  const path = '.github/workflows/remediation-engine.yml';
  const { content } = api(`repos/${REPO}/contents/${path}`);
  const ref = /remediation\.yml@([0-9a-f]{40})/.exec(
    Buffer.from(content, 'base64').toString(),
  )?.[1];
  if (!ref) throw new Error('The acceptance repository is not seeded with an engine commit');
  return ref;
}

/** A commit without parents that holds only `files`. */
function orphanCommit(files, id, identity) {
  const { sha: tree } = apiWithBody('POST', `repos/${REPO}/git/trees`, {
    tree: Object.entries(files).map(([path, content]) => ({
      path,
      mode: '100644',
      type: 'blob',
      content,
    })),
  });
  const person = { name: identity.name, email: identity.email };
  return apiWithBody('POST', `repos/${REPO}/git/commits`, {
    message: `test(e2e): ${id} start\n\nSigned-off-by: ${person.name} <${person.email}>`,
    tree,
    parents: [],
    author: person,
    committer: person,
  }).sha;
}

async function exercise(id, def, identity, token, { stamp, main, mainSha, created }) {
  let base = main;
  const mkBranch = (repo, name, sha) => {
    apiWithBody('POST', `repos/${repo}/git/refs`, { ref: `refs/heads/${name}`, sha });
    if (repo === REPO) created.branches.push(name);
  };
  if (def.baseFiles) {
    base = `e2e/${id.toLowerCase()}-base-${stamp}`;
    mkBranch(REPO, base, mainSha);
    const files = typeof def.baseFiles === 'function' ? def.baseFiles() : def.baseFiles;
    for (const [p, c] of Object.entries(files))
      upsertFile(REPO, base, p, c, `test(e2e): ${id} base configuration`, identity);
  }
  if (def.fromScratch) {
    base = `e2e/${id.toLowerCase()}-base-${stamp}`;
    mkBranch(REPO, base, orphanCommit(def.fromScratch(seededEngineRef()), id, identity));
  }
  const head = `e2e/${id.toLowerCase()}-${stamp}`;
  created.head = head;
  // A fork scenario pushes its branch to the fork and opens the pull request across repositories.
  const headRepo = def.fork ? (created.fork = await createFork(process.env.E2E_FORK_OWNER)) : REPO;
  mkBranch(
    headRepo,
    head,
    api(`repos/${headRepo}/git/ref/heads/${def.fork ? main : base}`).object.sha,
  );
  for (const [p, c] of Object.entries(typeof def.files === 'function' ? def.files() : def.files))
    upsertFile(headRepo, head, p, c, `test(e2e): ${id} ${def.title}`, identity);

  const pr = apiWithBody('POST', `repos/${REPO}/pulls`, {
    title: `test(e2e): scenario ${id} - ${def.title}`,
    head: def.fork ? `${headRepo.split('/')[0]}:${head}` : head,
    ...(def.fork ? { head_repo: headRepo } : {}),
    base,
    body: `Automated acceptance scenario ${id}.`,
    ...(def.draft ? { draft: true } : {}),
  });
  created.pr = pr.number;
  if (def.label) {
    gh(['api', '--method', 'POST', `repos/${REPO}/issues/${pr.number}/labels`, '--input', '-'], {
      input: JSON.stringify({ labels: [def.label] }),
    });
    // The `opened` event carried no label yet: a new commit triggers a run that sees it.
    upsertFile(
      headRepo,
      head,
      'src/touch.txt',
      `${stamp}\n`,
      `test(e2e): ${id} trigger after labelling`,
      identity,
    );
  }
  let headSha = api(`repos/${headRepo}/git/ref/heads/${head}`).object.sha;
  log(`${id}: PR #${pr.number} head ${headSha.slice(0, 7)}; waiting for the workflow...`);
  if (def.flow === 'stale-head') {
    headSha = await pushDuringRun(id, headRepo, head, headSha, identity, stamp);
  }
  let closedRun;
  if (def.flow === 'close-during-run') {
    closedRun = await waitForVerification(headSha);
    gh(['api', '--method', 'PATCH', `repos/${REPO}/pulls/${pr.number}`, '-f', 'state=closed']);
    log(`${id}: closed #${pr.number} during run ${closedRun}`);
  }
  let closeCleanup;
  if (def.flow === 'close-during-publish') {
    const closed = await closeDuringPublish(id, { prNumber: pr.number, headSha });
    closedRun = closed.runId;
    closeCleanup = closed.cleanup;
  }
  // Closing adds a cleanup run on the same commit: the one to check is the run it interrupted.
  let last = await waitForRun(headSha);
  const base0 = { prNumber: pr.number, headBranch: head, headSha };
  const failures = [];
  // B3: the draft is skipped; marking it ready for review starts the full run.
  if (def.draft) {
    const draft = collect(last, base0);
    failures.push(...baseFailures(last, draft).map((f) => `draft: ${f}`), ...def.draftCheck(draft));
    const t0 = Date.now() - 5000;
    gh(['pr', 'ready', String(pr.number), '-R', REPO]);
    log(`${id}: marked #${pr.number} ready for review after run ${last.id}`);
    last = (await cleanupRunOf(headSha, t0)) ?? last;
    if (last.created_at && new Date(last.created_at).getTime() < t0) {
      failures.push('FAILED: marking the pull request ready started no run');
    }
  }
  const run = closedRun ? api(`repos/${REPO}/actions/runs/${closedRun}`) : last;
  const facts = runFacts(run);
  const ctx = collect(run, base0);
  failures.push(...baseFailures(run, ctx, def), ...def.check(ctx));

  if (def.flow === 'close-during-publish' && closeCleanup?.conclusion !== 'success') {
    failures.push(`FAILED: the cleanup run ends well (got: ${closeCleanup?.conclusion})`);
  }
  if (def.flow === 'idempotency') {
    failures.push(...(await idempotencyFlow(run, base0, ctx, identity)));
  }
  if (def.flow === 'partial-rerun') {
    failures.push(...(await partialRerunFlow(run, base0, ctx)));
  }
  if (def.flow === 'app') {
    failures.push(...(await appFlow(base0, ctx)));
  }
  if (def.flow === 'merge') {
    failures.push(...(await mergeFlow(id, base0, ctx)));
  }
  if (def.flow === 'fix-state') {
    failures.push(...(await fixStateFlow(id, def, base0, ctx, identity)));
  }
  if (def.flow === 'reject') {
    failures.push(...(await rejectFlow(base0, { ...ctx, run })));
  }
  if (def.flow === 'leftovers') {
    failures.push(...(await leftoversFlow(id, base0, ctx, { base, created, identity })));
  }
  if (def.flow === 'close') {
    failures.push(...(await closeFlow(base0, ctx)));
  }
  return {
    id,
    pr: pr.number,
    run: run.html_url,
    conclusion: run.conclusion,
    ...facts,
    failures,
    secretTokenChecked: token.length > 0,
  };
}

/** Configuration that makes Dependabot open one version update against `target`. */
const dependabotConfig = (target) => `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    target-branch: ${target}
    schedule:
      interval: daily
    open-pull-requests-limit: 1
    allow:
      - dependency-name: ansi-regex
    ignore:
      - dependency-name: ansi-regex
        update-types: ['version-update:semver-major']
`;

/**
 * B1: a branch with an old dependency and a Dependabot configuration that targets it. GitHub runs
 * Dependabot when the configuration changes; the driver waits for its pull request, which can
 * take long, and checks the run on it. The configuration is removed afterwards.
 */
async function dependabotExercise(id, def, identity, { stamp, main, mainSha, created }) {
  const target = `e2e/${id.toLowerCase()}-target-${stamp}`;
  apiWithBody('POST', `repos/${REPO}/git/refs`, { ref: `refs/heads/${target}`, sha: mainSha });
  created.branches.push(target);
  for (const [p, c] of Object.entries(def.files()))
    upsertFile(REPO, target, p, c, `test(e2e): ${id} old dependency`, identity);
  const config = '.github/dependabot.yml';
  created.files.push({ path: config, branch: main, identity });
  upsertFile(
    REPO,
    main,
    config,
    dependabotConfig(target),
    `test(e2e): ${id} enable Dependabot`,
    identity,
  );
  log(`${id}: waiting for Dependabot to open a pull request against ${target}...`);
  const deadline = Date.now() + 120 * 60_000;
  let pr;
  while (!pr && Date.now() < deadline) {
    await sleep(30_000);
    pr = api(`repos/${REPO}/pulls?state=open&base=${encodeURIComponent(target)}&per_page=20`).find(
      (p) => p.user.login === 'dependabot[bot]',
    );
  }
  if (!pr)
    return { id, failures: ['FAILED: Dependabot opened no pull request within 120 minutes'] };
  created.pr = pr.number;
  created.branches.push(pr.head.ref);
  log(`${id}: Dependabot opened #${pr.number} (${pr.head.ref}); waiting for the workflow...`);
  const run = await waitForRun(pr.head.sha);
  const ctx = collect(run, { prNumber: pr.number, headBranch: pr.head.ref, headSha: pr.head.sha });
  return {
    id,
    pr: pr.number,
    run: run.html_url,
    conclusion: run.conclusion,
    ...runFacts(run),
    failures: [...baseFailures(run, ctx, def), ...def.check(ctx)],
  };
}

/** Starts the improvement loop with `inputs` and waits for the run to end. */
async function dispatchImprove(inputs) {
  const t0 = Date.now() - 5000;
  const all = { engine_ref: seededEngineRef(), rehearsal: 'true', ...inputs };
  gh(['workflow', 'run', 'improve.yml', '-R', REPO, '--json'], { input: JSON.stringify(all) });
  const title = `Improvement loop · ${all.source} ${all.reference} · rehearsal · ${all.proposal_fixture ?? 'none'}`;
  const deadline = Date.now() + 40 * 60_000;
  while (Date.now() < deadline) {
    await sleep(10_000);
    const run = api(
      `repos/${REPO}/actions/workflows/improve.yml/runs?event=workflow_dispatch&per_page=20`,
    ).workflow_runs.find(
      (r) => r.display_title === title && new Date(r.created_at).getTime() >= t0,
    );
    if (run?.status === 'completed') return run;
  }
  throw new Error('Timed out waiting for the improvement loop');
}

/** One JSON file of the artifacts of a run of the improvement loop. */
function improveArtifact(run, name, file) {
  const dir = mkdtempSync(join(tmpdir(), 're-e2e-'));
  gh(['run', 'download', String(run.id), '-R', REPO, '-n', name, '-D', dir]);
  return JSON.parse(readFileSync(join(dir, file), 'utf8'));
}

/** C5: a rehearsal of the improvement loop; its pull request goes to the acceptance repository. */
async function improveExercise(id, def, created) {
  const run = await dispatchImprove(def.improve);
  log(`${id}: improvement loop ${run.html_url} (${run.conclusion})`);
  const { jobs } = runFacts(run);
  // The body of the pull request names the run that opened it.
  const pr = api(`repos/${REPO}/pulls?state=all&per_page=50`).find(
    (p) => p.head.ref.startsWith('improve/') && p.body?.includes(`/runs/${run.id}`),
  );
  if (pr) {
    created.pr = pr.number;
    created.branches.push(pr.head.ref);
  }
  const files = pr
    ? api(`repos/${REPO}/pulls/${pr.number}/files?per_page=20`).map((f) => f.filename)
    : [];
  const conclusionOf = (job) => jobs.find((j) => j.name === job)?.conclusion ?? 'skipped';
  return {
    id,
    pr: pr?.number,
    run: run.html_url,
    conclusion: run.conclusion,
    ...runFacts(run),
    failures: def.check({ run, pr, files, conclusionOf }),
  };
}

/** A person closes the second pull request without merging: the loop can use it as a failure. */
async function rejectFlow(base0, ctx) {
  const n = ctx.remediationPr?.number;
  if (!n) return ['FAILED: there is no second pull request to close'];
  const t0 = Date.now() - 5000;
  gh(['api', '--method', 'PATCH', `repos/${REPO}/pulls/${n}`, '-f', 'state=closed']);
  const done = await cleanupRunOf(ctx.remediationTip, t0);
  if (!done) return ['FAILED: closing the second pull request started no run'];
  const failures = outcomeFailures(done, {
    originalPullRequest: base0.prNumber,
    remediationPullRequest: n,
    outcome: 'closed',
    endedBy: 'remediation-pull-request',
  });
  const run = await dispatchImprove({
    source: 'closed',
    reference: String(done.id),
    stop_after: 'intake',
  });
  log(`S34: intake of the closed pull request: ${run.html_url}`);
  if (run.conclusion !== 'success') {
    return [...failures, `FAILED: the intake is ${run.conclusion} (${run.html_url})`];
  }
  const facts = improveArtifact(run, 'improve-failure', 'failure.json');
  // Exactly the facts of ADR-040: no path, name, code or text of the pull request.
  const expected = {
    source: 'closed-pull-request',
    run: String(ctx.run.id),
    model: ctx.record.remediations[0].agent.model,
    driver: 'pg',
    language: 'javascript',
    caseClass: 'literal',
    outcome: 'closed',
    checks: [],
  };
  if (JSON.stringify(facts) !== JSON.stringify(expected)) {
    failures.push(`FAILED: the facts of the failure are ${JSON.stringify(facts)}`);
  }
  return failures;
}

async function runAll() {
  const identity = noreplyIdentity();
  const { token, scenarios } = buildScenarios(identity.login);
  const ids =
    positional.length > 0
      ? positional
      : Object.keys(scenarios).filter((id) => !['S6', 'S28'].includes(id));
  const unknown = ids.filter((id) => !scenarios[id]);
  if (unknown.length > 0) throw new Error(`Unknown scenarios: ${unknown.join(', ')}`);
  const results = [];
  // S28 writes to the default branch. GitHub may start no run for a pull request that closes right
  // after its base branch changes (ADR-029), so it waits for the scenarios that close theirs.
  const alone = ids.filter((id) => scenarios[id].flow === 'dependabot');
  let pending = ids.filter((id) => !alone.includes(id));
  // The others share nothing: each one has its own branches and pull requests.
  const lane = async () => {
    for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
      const def = scenarios[id];
      if (def.fork && !process.env.E2E_FORK_OWNER) {
        results.push({
          id,
          failures: [
            'NOT RUN: S6 needs a fork owned by another account or organization (set E2E_FORK_OWNER)',
          ],
        });
        continue;
      }
      try {
        results.push(await runScenario(id, def, identity, token));
      } catch (e) {
        results.push({ id, failures: [`FAILED: ${e.message}`] });
      }
    }
  };
  await Promise.all(Array.from({ length: Number(flag('jobs') ?? 1) }, lane));
  pending = alone;
  await lane();
  results.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  for (const r of results) {
    log(
      `\n${r.id}: ${r.failures.length === 0 ? 'PASS' : 'FAIL'}${r.pr ? ` · PR #${r.pr}` : ''}${r.run ? ` · ${r.run}` : ''}`,
    );
    if (r.wallSeconds !== undefined) {
      log(
        `  wall ${r.wallSeconds}s · billable ≈ ${r.billableMinutes} min · jobs: ${r.jobs.map((j) => `${j.name} ${j.seconds}s`).join(', ')}`,
      );
    }
    for (const f of r.failures) log(`  ${f}`);
  }
  writeFileSync(join(tmpdir(), 're-e2e-results.json'), JSON.stringify(results, null, 2));
  process.exitCode = results.every((r) => r.failures.length === 0) ? 0 : 1;
}

if (command === 'setup') setup();
else if (command === 'run') await runAll();
else throw new Error(`Unknown command ${command}`);
