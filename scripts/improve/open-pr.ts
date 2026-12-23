/**
 * Last step of the improvement loop (ADR-040): opens the pull request a person will review. Its job
 * can write to the engine's repository, so it has no API key, no reserved case and no installed
 * dependency: this file, `change.ts` and `limits.ts` import only Node. It creates a branch and a
 * pull request; it never merges, approves or touches an existing branch.
 *
 *   node scripts/improve/open-pr.ts CHANGE_JSON VERDICT_JSON
 *
 * Needs GH_TOKEN (installation token of the App), APP_SLUG, CHANGE_SHA256, VERDICT_SHA256 and the
 * GITHUB_* variables of the runner. A rehearsal goes to the repository that runs the workflow.
 */
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { changeProblems, readPinned, sha256 } from './change.ts';
import type { Change, Counts, Verdict } from './change.ts';
import { BUNDLE_PATH, LEARNED_RULES_PATH, WRITABLE_PATHS } from './limits.ts';

const ENGINE_REPOSITORY = 'manicho/remediation-engine';
const ENGINE = join(import.meta.dirname, '../..');

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

const [changePath, verdictPath] = process.argv.slice(2);
if (!changePath || !verdictPath) throw new Error('Usage: open-pr.ts CHANGE_JSON VERDICT_JSON');
const change = readPinned<Change>(changePath, process.env['CHANGE_SHA256']);
const verdict = readPinned<Verdict>(verdictPath, process.env['VERDICT_SHA256']);
if (verdict.accepted !== true) throw new Error('The measurement did not accept the change.');
if (verdict.changeSha256 !== process.env['CHANGE_SHA256']) {
  throw new Error('The verdict is about another change.');
}
const problems = changeProblems(change, ENGINE);
if (problems.length > 0) {
  throw new Error(`The change is outside the limits of the loop:\n- ${problems.join('\n- ')}`);
}
const repository = verdict.rehearsal ? env('GITHUB_REPOSITORY') : ENGINE_REPOSITORY;
if (verdict.rehearsal && repository === ENGINE_REPOSITORY) {
  throw new Error('A rehearsal cannot open a pull request in the repository of the engine.');
}

async function api<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env('GH_TOKEN')}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'remediation-engine',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${path}.`);
  return (await res.json()) as T;
}
const repo = `/repos/${repository}`;

const { rules } = JSON.parse(change.files[LEARNED_RULES_PATH]) as {
  rules: { action: string; text: string }[];
};
const rule = rules.at(-1) as { action: string; text: string };
const runUrl = `${env('GITHUB_SERVER_URL')}/${env('GITHUB_REPOSITORY')}/actions/runs/${env('GITHUB_RUN_ID')}`;
const title = `${verdict.rehearsal ? 'test: rehearse' : 'feat: learn'} rule ${change.ruleId} for ${verdict.failure.caseClass} SQL injection fixes`;
const cell = (c: Counts) => `${c.verified} / ${c.declined} / ${c.wrong}`;
const text = [
  verdict.rehearsal
    ? '**Rehearsal of the improvement loop. Do not merge.**'
    : 'Opened by the supervised improvement loop (ADR-040). **A person decides whether to merge it.**',
  '',
  '## The failure',
  '',
  `\`${verdict.failure.model}\`, class \`${verdict.failure.caseClass}\`: ${verdict.failure.outcome} (${verdict.failure.source}, run ${verdict.failure.run}).`,
  '',
  '## The change',
  '',
  `Case \`${change.caseId}\`, and rule ${change.ruleId} of the prompt (${rule.action}):`,
  '',
  `    ${rule.text}`,
  '',
  '## The measurement',
  '',
  `\`${verdict.failure.model}\` got the new case right ${verdict.newCase.before} of ${verdict.newCase.repeats} times before the change, and ${verdict.newCase.after} of ${verdict.newCase.repeats} after it.`,
  '',
  'Verified fixes / declined as expected / wrong fixes that would be published, over the public and the reserved cases, without the new one:',
  '',
  '| Model | Class | Before | After |',
  '|---|---|---|---|',
  ...verdict.rows.map(
    (r) => `| \`${r.model}\` | ${r.group} | ${cell(r.before)} | ${cell(r.after)} |`,
  ),
  '',
  `Cost of the measurement: ${verdict.spentUsd} USD. Run: ${runUrl}`,
  '',
  '## Before merging',
  '',
  '- The rule states a general principle and does not make the model decline ordinary values.',
  '- The case is synthetic, and its expected result is right.',
  '- After merging, record the new results in `test/quality/baselines.json`: the loop does not run again until they match the prompt.',
].join('\n');

const { default_branch: main } = await api<{ default_branch: string }>('GET', repo);
let parent = change.baseSha;
if (verdict.rehearsal) {
  parent = (await api<{ object: { sha: string } }>('GET', `${repo}/git/ref/heads/${main}`)).object
    .sha;
} else {
  const { status } = await api<{ status: string }>(
    'GET',
    `${repo}/compare/${main}...${change.baseSha}`,
  );
  if (status !== 'identical' && status !== 'behind') {
    throw new Error(`The change was built on a commit that is not in ${main}.`);
  }
}
const base = await api<{ tree: { sha: string } }>('GET', `${repo}/git/commits/${parent}`);
// The bundle says nothing in a rehearsal, whose repository does not hold the engine.
const paths = WRITABLE_PATHS.filter((p) => !verdict.rehearsal || p !== BUNDLE_PATH);
const tree = [];
for (const path of paths) {
  const blob = await api<{ sha: string }>('POST', `${repo}/git/blobs`, {
    content: Buffer.from(change.files[path]).toString('base64'),
    encoding: 'base64',
  });
  tree.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
}
const { sha: treeSha } = await api<{ sha: string }>('POST', `${repo}/git/trees`, {
  base_tree: base.tree.sha,
  tree,
});
const bot = `${env('APP_SLUG')}[bot]`;
const { id } = await api<{ id: number }>('GET', `/users/${encodeURIComponent(bot)}`);
const commit = await api<{ sha: string }>('POST', `${repo}/git/commits`, {
  message: `${title}\n\nMeasured in ${runUrl}\n\nSigned-off-by: ${bot} <${id}+${bot}@users.noreply.github.com>`,
  tree: treeSha,
  parents: [parent],
});
const branch = `improve/${change.ruleId.toLowerCase()}-${sha256(change.caseId + env('GITHUB_RUN_ID')).slice(0, 8)}`;
await api('POST', `${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha });
const pr = await api<{ number: number; html_url: string }>('POST', `${repo}/pulls`, {
  title,
  head: branch,
  base: main,
  body: text,
});
console.log(`Opened ${pr.html_url}`);
const summary = process.env['GITHUB_STEP_SUMMARY'];
if (summary) appendFileSync(summary, `Opened ${pr.html_url}\n`);
