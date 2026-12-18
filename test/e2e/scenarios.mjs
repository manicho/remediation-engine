// End-to-end scenarios (docs §4.2). Each scenario describes the pull request to open in the
// acceptance repository and what must hold afterwards. Secrets are generated at run time.
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** gitleaks generic rules ignore low-entropy values, so retry until the token is detectable. */
function highEntropyToken() {
  for (;;) {
    const t = randomBytes(24).toString('base64url');
    const counts = {};
    for (const ch of t) counts[ch] = (counts[ch] ?? 0) + 1;
    const h = -Object.values(counts).reduce(
      (a, n) => a + (n / t.length) * Math.log2(n / t.length),
      0,
    );
    if (h >= 4.5) return t;
  }
}

export const MARKER = '<!-- remediation-engine:summary -->';
export const SKIP_LABEL = 'remediation-engine:skip';

const view = `'use strict';

// Introduced by the pull request: untrusted data written to an HTML sink.
exports.render = (el, name) => {
  el.innerHTML = '<h1>Hello ' + name + '</h1>';
};
`;

/**
 * `package.json` and `package-lock.json` for the acceptance repository with the given dependencies,
 * resolved by npm as of `before` so that old, vulnerable versions resolve the way they did then.
 */
export function npmFiles(dependencies, before) {
  const dir = mkdtempSync(join(tmpdir(), 're-e2e-npm-'));
  const seed = join(import.meta.dirname, 'seed');
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify(
      {
        ...JSON.parse(readFileSync(join(seed, 'package.json'), 'utf8')),
        dependencies: Object.fromEntries(
          Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)),
        ),
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(dir, 'package-lock.json'), readFileSync(join(seed, 'package-lock.json')));
  execFileSync(
    'npm',
    [
      'install',
      '--package-lock-only',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      `--before=${before}`,
      '--registry=https://registry.npmjs.org/',
    ],
    { cwd: dir, stdio: 'pipe' },
  );
  return {
    'package.json': readFileSync(join(dir, 'package.json'), 'utf8'),
    'package-lock.json': readFileSync(join(dir, 'package-lock.json'), 'utf8'),
  };
}

const STATIC_CHECKS = ['V1', 'V2', 'V5', 'V6', 'V7'];
const decisionFor = (record, pkg) =>
  record?.decisions.find((d) => {
    const f = record.findings.new.find((x) => x.id === d.findingId);
    return f?.location?.packageName === pkg;
  });

/** The facts about the second pull request that the dependency scenarios assert on. */
const secondPr = (c) => c.remediationPr;

export function buildScenarios() {
  const token = highEntropyToken();
  return {
    token,
    scenarios: {
      S1: {
        title: 'PR without new findings',
        files: { 'src/util.js': "'use strict';\n\nexports.double = (n) => n * 2;\n" },
        check: ({ comment, record, comments }) => [
          ...must(comments.length === 1, 'exactly one engine comment'),
          ...must(comment?.includes('No new findings'), 'comment says "No new findings"'),
          ...must(
            record?.mode === 'FULL' && record.findings.new.length === 0,
            'FULL mode, no new findings',
          ),
        ],
      },
      S5: {
        title: 'PR introducing XSS and a secret',
        files: {
          'src/view.js': view,
          'src/config.js': `'use strict';\n\nexports.apiKey = "${token}";\n`,
        },
        check: ({ comment, record, comments, logs, summaryText }) => [
          ...must(comments.length === 1, 'exactly one engine comment'),
          ...must(
            comment?.includes('Cross-site scripting') && comment.includes('Exposed secret'),
            'comment lists XSS and secret',
          ),
          ...must(
            record?.findings.new.some(
              (f) => f.category === 'security.secret' && f.evidence.redacted === true,
            ),
            'secret finding is redacted',
          ),
          ...must(
            record?.findings.new.some((f) => f.category === 'security.xss'),
            'XSS finding present',
          ),
          ...must(
            ![comment, JSON.stringify(record), logs, summaryText].some((t) => t?.includes(token)),
            'the secret value appears nowhere (comment, record, logs, summary)',
          ),
        ],
      },
      S10: {
        title: 'Invalid configuration on the base branch',
        baseFiles: { '.github/remediation-engine.yml': 'version: 2\nunknown: true\n' },
        files: { 'src/view.js': view },
        check: ({ comment, record }) => [
          ...must(
            record?.mode === 'DETECT_ONLY' && record.modeReason === 'DETECT_ONLY_CONFIG_INVALID',
            'DETECT_ONLY_CONFIG_INVALID',
          ),
          ...must(
            record?.config.status === 'invalid' && record.config.errors?.length > 0,
            'config errors recorded',
          ),
          ...must(
            comment?.includes('Configuration error'),
            'comment shows the configuration error',
          ),
          ...must(
            record?.findings.new.some((f) => f.category === 'security.xss'),
            'findings still reported',
          ),
        ],
      },
      S11: {
        title: 'PR labelled remediation-engine:skip',
        label: SKIP_LABEL,
        files: { 'src/view.js': view },
        check: ({ comments, record }) => [
          ...must(comments.length === 0, 'no comment is posted'),
          ...must(record?.mode === 'SKIP' && record.modeReason === 'SKIP_LABEL', 'SKIP_LABEL'),
          ...must(record?.findings.new.length === 0, 'nothing analyzed'),
          ...must(record?.publication.status === 'skipped', 'publication is recorded as skipped'),
        ],
      },

      S2: {
        title: 'PR adding two vulnerable dependencies (patch fixes)',
        files: () => npmFiles({ 'ansi-regex': '5.0.0', json5: '^2.2.1' }, '2022-11-01'),
        flow: 'idempotency',
        check: (c) => [
          ...must(c.comments.length === 1, 'exactly one engine comment'),
          ...must(
            c.record?.remediations.length === 2 &&
              c.record.remediations.every((r) => r.status === 'verified'),
            'two verified remediations',
          ),
          ...must(
            c.record?.remediations.every((r) =>
              STATIC_CHECKS.every((id) =>
                r.verification.some((v) => v.checkId === id && v.status === 'Passed'),
              ),
            ),
            'V1, V2, V5, V6 and V7 passed for each remediation',
          ),
          ...must(
            c.record?.remediations.some((r) => r.plan.packageName === 'json5') &&
              c.record.remediations.some((r) => r.plan.packageName === 'ansi-regex'),
            'json5 and ansi-regex are remediated',
          ),
          ...must(
            secondPr(c)?.state === 'open' && secondPr(c).base === c.headBranch,
            'a second pull request is open against the original branch',
          ),
          ...must(
            c.remediationCommits?.length === 2 &&
              c.remediationCommits.every((m) => /^fix\(deps\): bump \S+ \S+ -> \S+/.test(m)),
            'one fix(deps) commit per dependency',
          ),
          ...must(
            c.remediationCommits?.every(
              (m) =>
                m.includes('Remediation-Run-Id:') &&
                m.includes('Remediation-Base-Sha: ' + c.headSha) &&
                m.includes('Remediation-Finding-Id:') &&
                m.includes('Remediation-Engine-Version:'),
            ),
            'commits carry the Remediation-* trailers',
          ),
          ...must(
            secondPr(c) && c.comment?.includes(`#${secondPr(c).number}`),
            'the comment links the second pull request',
          ),
          ...must(
            c.record?.combinedVerification.every((v) => v.status === 'Not Run'),
            'dynamic checks are reported as Not Run (M3)',
          ),
        ],
      },
      S2b: {
        title: 'Major jump and out-of-range transitive abstain',
        files: () => ({
          ...npmFiles({ minimist: '0.0.8', express: '4.17.1' }, '2020-06-01'),
        }),
        check: (c) => [
          ...must(
            decisionFor(c.record, 'minimist')?.code === 'ABSTAIN_MAJOR_UPGRADE',
            'minimist abstains with ABSTAIN_MAJOR_UPGRADE',
          ),
          ...must(
            decisionFor(c.record, 'path-to-regexp')?.code === 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
            'path-to-regexp abstains with ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
          ),
          ...must(
            !c.record?.remediations.some((r) =>
              ['minimist', 'path-to-regexp'].includes(r.plan.packageName),
            ),
            'neither abstained package is remediated',
          ),
          ...must(c.comments.length === 1, 'exactly one engine comment'),
        ],
      },
      S2c: {
        title: 'Transitive vulnerability fixed inside the declared range',
        files: () => npmFiles({ mkdirp: '0.5.5' }, '2022-03-01'),
        check: (c) => [
          ...must(
            c.record?.remediations.some(
              (r) =>
                r.plan.packageName === 'minimist' &&
                r.plan.direct === false &&
                r.status === 'verified',
            ),
            'minimist (transitive) is remediated',
          ),
          ...must(
            secondPr(c)?.files?.length === 1 && secondPr(c).files[0] === 'package-lock.json',
            'the second pull request changes only package-lock.json',
          ),
        ],
      },
      S8: {
        title: 'Push during the run: no publication on a stale SHA',
        files: () => npmFiles({ 'ansi-regex': '5.0.0', json5: '^2.2.1' }, '2022-11-01'),
        flow: 'stale-head',
        check: (c) => [
          ...must(
            secondPr(c)?.state === 'open',
            'the second pull request exists after the final run',
          ),
          ...must(
            c.remediationRootParent === c.headSha,
            'the remediation branch is rooted on the latest head, never on the stale one',
          ),
          ...must(c.comments.length === 1, 'exactly one engine comment'),
        ],
      },
      S12: {
        title: 'Closing the pull request cleans up the second one',
        files: () => npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01'),
        flow: 'close',
        check: (c) => [
          ...must(secondPr(c)?.state === 'open', 'a second pull request was open before closing'),
        ],
      },
      S6: {
        title: 'PR from a fork',
        fork: true,
        files: { 'src/view.js': view },
        check: ({ comments, record }) => [
          ...must(comments.length === 0, 'no comment (read-only token)'),
          ...must(
            record?.mode === 'DETECT_ONLY' && record.modeReason === 'DETECT_ONLY_FORK',
            'DETECT_ONLY_FORK',
          ),
          ...must(
            record?.publication.status === 'summary-only',
            'only the job summary is published',
          ),
          ...must(
            record?.findings.new.some((f) => f.category === 'security.xss'),
            'detection still ran',
          ),
        ],
      },
    },
  };
}

function must(ok, what) {
  return ok ? [] : [`FAILED: ${what}`];
}
