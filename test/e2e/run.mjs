// Drives the acceptance repository: `node test/e2e/run.mjs <setup|run|cleanup> [options]`.
//   setup   --engine-ref <ref>         create (if needed) and seed the acceptance repository
//   run     [S1 S5 ...] [--keep]       open one pull request per scenario and verify the outcome
// Environment: E2E_REPO (default manicho/remediation-engine-e2e), E2E_FORK_OWNER (for S6).
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { api, apiWithBody, gh, noreplyIdentity, sleep } from './lib.mjs';
import { MARKER, buildScenarios } from './scenarios.mjs';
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
    author: identity,
    committer: identity,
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

function downloadRecord(run) {
  const dir = mkdtempSync(join(tmpdir(), 're-e2e-'));
  const res = gh(
    ['run', 'download', String(run.id), '-R', REPO, '-p', 'remediation-engine-*', '-D', dir],
    { allowFailure: true },
  );
  if (res === null) return { record: undefined, analysis: undefined };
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
  return { record: read('remediation-run.json'), analysis: read('analysis.json') };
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

async function runScenario(id, def, identity, token) {
  const stamp = Date.now().toString(36);
  const main = api(`repos/${REPO}`).default_branch;
  const mainSha = api(`repos/${REPO}/git/ref/heads/${main}`).object.sha;
  const created = { branches: [], pr: null, fork: null };
  let base = main;
  const mkBranch = (repo, name, sha) => {
    apiWithBody('POST', `repos/${repo}/git/refs`, { ref: `refs/heads/${name}`, sha });
    if (repo === REPO) created.branches.push(name);
  };
  if (def.baseFiles) {
    base = `e2e/${id.toLowerCase()}-base-${stamp}`;
    mkBranch(REPO, base, mainSha);
    for (const [p, c] of Object.entries(def.baseFiles))
      upsertFile(REPO, base, p, c, `test(e2e): ${id} base configuration`, identity);
  }
  const head = `e2e/${id.toLowerCase()}-${stamp}`;
  // A fork scenario pushes its branch to the fork and opens the pull request across repositories.
  const headRepo = def.fork ? (created.fork = await createFork(process.env.E2E_FORK_OWNER)) : REPO;
  mkBranch(
    headRepo,
    head,
    api(`repos/${headRepo}/git/ref/heads/${def.fork ? main : base}`).object.sha,
  );
  for (const [p, c] of Object.entries(def.files))
    upsertFile(headRepo, head, p, c, `test(e2e): ${id} ${def.title}`, identity);

  const pr = apiWithBody('POST', `repos/${REPO}/pulls`, {
    title: `test(e2e): scenario ${id} - ${def.title}`,
    head: def.fork ? `${headRepo.split('/')[0]}:${head}` : head,
    ...(def.fork ? { head_repo: headRepo } : {}),
    base,
    body: `Automated acceptance scenario ${id}.`,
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
  const headSha = api(`repos/${headRepo}/git/ref/heads/${head}`).object.sha;
  log(`${id}: PR #${pr.number} head ${headSha.slice(0, 7)}; waiting for the workflow...`);
  const run = await waitForRun(headSha);
  const facts = runFacts(run);
  const { record } = downloadRecord(run);
  const comments = api(`repos/${REPO}/issues/${pr.number}/comments?per_page=100`).filter((c) =>
    c.body.includes(MARKER),
  );
  const logs =
    gh(['run', 'view', String(run.id), '-R', REPO, '--log'], { allowFailure: true }) ?? '';
  const failures = [];
  if (run.conclusion !== 'success')
    failures.push(`FAILED: workflow conclusion is ${run.conclusion}`);
  if (record) {
    try {
      assertSchema('remediation-run', record);
    } catch (e) {
      failures.push(`FAILED: remediation-run.json invalid: ${e.message}`);
    }
  } else failures.push('FAILED: remediation-run.json artifact missing');
  failures.push(
    ...def.check({
      comment: comments[0]?.body,
      comments,
      record,
      logs,
      summaryText: record ? JSON.stringify(record) : '',
    }),
  );

  if (!rest.includes('--keep')) {
    gh(['api', '--method', 'PATCH', `repos/${REPO}/pulls/${pr.number}`, '-f', 'state=closed'], {
      allowFailure: true,
    });
    for (const b of created.branches)
      gh(['api', '--method', 'DELETE', `repos/${REPO}/git/refs/heads/${b}`], {
        allowFailure: true,
      });
    // The fork is kept for reuse (deleting a repository needs the delete_repo scope, which
    // this tool does not request); only the temporary branch is removed.
    if (created.fork) {
      gh(['api', '--method', 'DELETE', `repos/${created.fork}/git/refs/heads/${head}`], {
        allowFailure: true,
      });
    }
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

async function runAll() {
  const identity = noreplyIdentity();
  const { token, scenarios } = buildScenarios();
  const ids =
    positional.length > 0 ? positional : Object.keys(scenarios).filter((id) => id !== 'S6');
  const results = [];
  for (const id of ids) {
    const def = scenarios[id];
    if (!def) throw new Error(`Unknown scenario ${id}`);
    if (def.fork && !process.env.E2E_FORK_OWNER) {
      results.push({
        id,
        failures: [
          'NOT RUN: S6 needs a fork owned by another account or organization (set E2E_FORK_OWNER)',
        ],
      });
      continue;
    }
    results.push(await runScenario(id, def, identity, token));
  }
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
