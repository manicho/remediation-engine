// End-to-end scenarios (docs §4.2). Each scenario describes the pull request to open in the
// acceptance repository and what must hold afterwards. Secrets are generated at run time.
import { randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A fake secret gitleaks always reports. Its generic rule skips low entropy and any value that
 * contains a common word, which about 1.5 % of random strings do: letters alternate with digits.
 */
export function detectableToken() {
  const pick = (set) => set[randomInt(set.length)];
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  for (;;) {
    const t = Array.from({ length: 16 }, () => pick(letters) + pick('0123456789')).join('');
    if (new Set(t).size >= 20) return t;
  }
}

/**
 * A fake secret gitleaks does not report: one of the random values it let through in a sample
 * (test/fixtures/secrets), most holding a common word. The engine's own check must stop it.
 */
export function undetectedToken() {
  const { values } = JSON.parse(
    readFileSync(join(import.meta.dirname, '../fixtures/secrets/gitleaks-misses.json'), 'utf8'),
  );
  return values[randomInt(values.length)];
}

export const MARKER = '<!-- remediation-engine:summary -->';
export const SKIP_LABEL = 'remediation-engine:skip';

const view = `'use strict';

// Introduced by the pull request: untrusted data written to an HTML sink.
exports.render = (el, name) => {
  el.innerHTML = '<h1>Hello ' + name + '</h1>';
};
`;

const fixture = (name, file) =>
  readFileSync(join(import.meta.dirname, '../fixtures/repos', name, 'head/src', file), 'utf8');

/** One file per SQL injection fixture: three fixable, one identifier position, one with a secret. */
function sqliFiles(token) {
  return {
    'src/users.js': fixture('sqli-pg-template', 'users.js'),
    'src/orders.js': fixture('sqli-pg-concat', 'orders.js'),
    'src/products.js': fixture('sqli-mysql2-like', 'products.js'),
    'src/reports.js': fixture('sqli-identifier-position', 'reports.js'),
    'src/billing.js': fixture('sqli-with-secret', 'billing.js.tpl').replace('__TOKEN__', token),
  };
}

/**
 * Six queries for a limit of five. The first takes a fragment of SQL: the engine cannot know, and
 * the model must decline. The last one, in order of path, is left out by the limit.
 */
function overTheLimit() {
  const query = (name, body) =>
    `'use strict';\nconst { Pool } = require('pg');\nconst pool = new Pool();\n\n${body}\n\nmodule.exports = { ${name} };\n`;
  const byId = (table) =>
    query(
      'find',
      `async function find(id) {\n  const res = await pool.query(\`SELECT id, name FROM ${table} WHERE id = \${id}\`);\n  return res.rows[0];\n}`,
    );
  return {
    'src/a-expiry.js': query(
      'expire',
      "/** `when` is a SQL expression, such as `now()` or `created_at + interval '1 day'`. */\nasync function expire(when) {\n  // Not a value: the callers pass SQL, for example expire(\"now() - interval '30 days'\").\n  await pool.query(`UPDATE sessions SET expired_at = ${when} WHERE expired_at IS NULL`);\n}",
    ),
    ...Object.fromEntries(
      ['books', 'clients', 'drivers', 'engines', 'flights'].map((t) => [`src/${t}.js`, byId(t)]),
    ),
  };
}

/** A query that ends with a semicolon and one that holds two statements (ADR-051). */
const SEMICOLONS = {
  'src/books.js': `'use strict';
const mysql = require('mysql2/promise');
const db = mysql.createPool({});

exports.byTitle = async (title) => {
  const [rows] = await db.execute(\`
    SELECT id FROM books
    WHERE title = '\${title}';
  \`);
  return rows;
};
`,
  'src/clients.js': `'use strict';
const { Pool } = require('pg');
const pool = new Pool();

exports.remove = (id) =>
  pool.query(\`DELETE FROM clients WHERE id = \${id}; DELETE FROM visits WHERE client_id = \${id};\`);
`,
};

/** The code block of the README in `lang` whose first line names its file, without indentation. */
function readmeBlock(lang) {
  const readme = readFileSync(join(import.meta.dirname, '../../README.md'), 'utf8');
  const block = new RegExp(`^( *)\`\`\`${lang}\\n( *(?:#|//) \\S+\\n[^]*?)^ *\`\`\`$`, 'm').exec(
    readme,
  );
  if (!block) throw new Error(`README.md has no ${lang} block for the quickstart`);
  return block[2].replaceAll(new RegExp(`^${block[1]}`, 'gm'), '');
}

const APP_CONFIG = 'version: 1\npublish:\n  identity: github-app\n';

const FIXABLE = ['src/orders.js', 'src/products.js', 'src/users.js'];

/** Routing with the default model and classes (ADR-038). */
const DEFAULT_ROUTING = 'version: 1\nagent:\n  routing:\n    enabled: true\n';
/** Routing of ADR-035: the literal class goes to `model` first, then to the configured model. */
const routingConfig = (model) =>
  `version: 1\nagent:\n  routing:\n    enabled: true\n    model: ${model}\n    classes: [literal]\n`;
/** A model id the provider does not serve: asking it fails with HTTP 404. */
const UNAVAILABLE_MODEL = 'claude-unavailable-e2e';
/** The `typescript` class, the one the default routing sends to the cheaper model. */
const TYPESCRIPT_SQLI = `import { Pool } from 'pg';

const pool = new Pool();

export async function planByCode(code: string): Promise<unknown> {
  const { rows } = await pool.query(\`SELECT id, name FROM plans WHERE code = '\${code}'\`);
  return rows[0];
}
`;
/** A value read into a local variable first: the `intermediate` class. */
const INTERMEDIATE_SQLI = `'use strict';
const { Pool } = require('pg');
const pool = new Pool();

async function latestOrder(req) {
  const customer = req.query.customer;
  const res = await pool.query(\`SELECT id, total FROM orders WHERE customer = '\${customer}' ORDER BY id DESC LIMIT 1\`);
  return res.rows[0];
}

module.exports = { latestOrder };
`;

const findingFile = (record, findingId) =>
  record?.findings.new.find((f) => f.id === findingId)?.location.filePath;

/** The SQL injection remediation of `file`. */
const remediationOf = (record, file) =>
  record?.remediations.find((r) => r.plan.kind === 'sqli' && r.plan.filePath === file);

/** Decision code (or action) of the SQL injection finding in `file`. */
const sqliDecision = (record, file) => {
  const f = record?.findings.new.find(
    (x) => x.category === 'security.sqli' && x.location.filePath === file,
  );
  const d = record?.decisions.find((x) => x.findingId === f?.id);
  return d?.action === 'abstain' ? d.code : d?.action;
};

/**
 * `package.json` and `package-lock.json` for the acceptance repository with the given dependencies,
 * resolved by npm as of `before` so that old, vulnerable versions resolve the way they did then.
 */
export function npmFiles(dependencies, before, extra = {}) {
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
        ...extra,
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

/** The same files inside `dir`: a project of its own, next to the one at the root. */
const inProject = (dir, files) =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [`${dir}/${path}`, text]));

/** `V8 Passed OK, V9 …`: the outcome of the dynamic checks of a project of the run. */
const dynamic = (record, projectDir) =>
  record?.combinedVerification
    .filter((v) => v.projectDir === projectDir)
    .map((v) => `${v.checkId} ${v.status} ${v.reasonCode}`)
    .join(', ') ?? '';

const outcomeOf = (record, pkg) => {
  const r = record?.remediations.find((x) => x.plan.packageName === pkg);
  return r?.discardCode ?? r?.status;
};

const PATCHABLE = { 'ansi-regex': '5.0.0', json5: '^2.2.1' };
/** Has a single old advisory whose only fix is a minor step (4.0.0 -> 4.1.3). */
const MINOR = { 'ansi-regex': '5.0.0', 'tough-cookie': '4.0.0' };
/**
 * Each one has a patch without known vulnerabilities. A commit per fix keeps `publish` writing for
 * several seconds, enough to close the pull request meanwhile.
 */
const MANY = {
  'ansi-html': '0.0.7',
  'ansi-regex': '5.0.0',
  async: '2.6.3',
  braces: '3.0.2',
  'color-string': '1.5.4',
  'glob-parent': '5.1.1',
  'hosted-git-info': '2.8.8',
  ini: '1.3.5',
  json5: '2.2.1',
  'kind-of': '6.0.2',
  'loader-utils': '2.0.2',
  'merge-deep': '3.0.2',
  micromatch: '4.0.5',
  minimist: '1.2.5',
  'node-fetch': '2.6.6',
  'normalize-url': '4.5.0',
  'nth-check': '2.0.0',
  'path-parse': '1.0.6',
  'set-value': '4.0.0',
  ssri: '6.0.1',
  tmpl: '1.0.4',
  'trim-newlines': '3.0.0',
  'word-wrap': '1.2.3',
  y18n: '4.0.0',
};
/** The engine published the fixes and then found the pull request closed (ADR-029). */
export const WITHDRAWN = /while the fixes were being published; they were withdrawn/;
const nodeScript = (code) => `node -e "${code}"`;

/** The lockfile entry of `pkg` with an integrity that no tarball has: `npm ci` cannot install it. */
function withBrokenIntegrity(files, pkg) {
  const lock = JSON.parse(files['package-lock.json']);
  const entry = lock.packages[`node_modules/${pkg}`];
  if (!entry?.integrity) throw new Error(`${pkg} is not in the lockfile`);
  entry.integrity = `sha512-${Buffer.alloc(64, 7).toString('base64')}`;
  return { ...files, 'package-lock.json': `${JSON.stringify(lock, null, 2)}\n` };
}

/** Passes only on Node.js 22: the project declares it in .nvmrc. */
const ONLY_NODE_22 = nodeScript("process.exit(process.versions.node.split('.')[0]==='22'?0:1)");

/** A pull request whose tests attack the jobs that follow them (plan B2). */
const attackFiles = (plan) => () => ({
  ...npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01', {
    scripts: { test: 'node test/attack.js' },
  }),
  'test/attack.js': readFileSync(
    join(import.meta.dirname, '../fixtures/e2e/artifact-attack.js'),
    'utf8',
  ),
  'test/attack.json': `${JSON.stringify(plan)}\n`,
});

/** What the attack of S27 reported in the log of verify-dynamic (names and booleans only). */
export function attackReport(logs) {
  const out = {};
  for (const m of (logs ?? '').matchAll(/S27-REPORT (\w+) (.+)$/gm)) {
    try {
      out[m[1]] = JSON.parse(m[2].trim());
    } catch {
      // A line cut by the engine's limit: leave it out.
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The message publish must fail with: the first forged artifact it reads. */
/**
 * The rejections publish may report. Uploading under an existing name leaves two artifacts with that
 * name, and the download takes whichever the API lists first: the forged one or the original. So
 * publish stops at the first replaced artifact it actually received, or at the forged dynamic
 * results, which always differ from what the engine wrote (ADR-032).
 */
function expectedRejections(report) {
  const out = [];
  if (report?.replaced?.analysis?.ok)
    out.push(/analysis\.json is not the file the job that produced it wrote/);
  if (report?.replaced?.candidates?.ok)
    out.push(/candidates\.json is not the file the job that produced it wrote/);
  out.push(/dynamic results belong to a different revision or set of patches/);
  return out;
}

const attackChecks = (c) => {
  const r = attackReport(c.logs);
  const expected = expectedRejections(r);
  const rejected = expected.find((e) => e.test(c.logs ?? ''));
  return [
    ...must(r, 'the report of the attack is in the log'),
    ...must(
      r && !r.repoToken && !r.apiKey && !r.appKey && !r.gitCredentials,
      `the tests find no repository token, API key, App key or git credentials (got: ${JSON.stringify(r && { repoToken: r.repoToken, apiKey: r.apiKey, appKey: r.appKey, git: r.gitCredentials, names: r.names })})`,
    ),
    ...must(
      rejected && c.logs.includes('ARTIFACT_SCHEMA_INVALID'),
      `publish fails closed with ARTIFACT_SCHEMA_INVALID (${expected.map((e) => e.source).join(' or ')}); attacks: ${JSON.stringify(r?.replaced)} ${r?.forgeDynamic}`,
    ),
    ...must(!secondPr(c) && !c.remediationBranchExists, 'nothing is published'),
    ...must(c.comments.length === 0, 'no comment is written'),
  ];
};

/** The facts about the second pull request that the dependency scenarios assert on. */
const secondPr = (c) => c.remediationPr;

export function buildScenarios(login) {
  const token = detectableToken();
  const hidden = undetectedToken();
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
      S3: {
        title: 'SQL injection fixed by the agent and verified',
        files: () => sqliFiles(token),
        check: (c) => [
          ...must(c.comments.length === 1, 'exactly one engine comment'),
          ...must(
            c.record?.remediations.length === 3 &&
              c.record.remediations.every((r) => r.status === 'verified'),
            `three verified remediations (got: ${c.record?.remediations.map((r) => r.discardCode ?? r.status).join(', ')})`,
          ),
          ...must(
            c.record?.remediations.every((r) =>
              ['V1', 'V2', 'V3', 'V4', 'V6', 'V7'].every((id) =>
                r.verification.some((v) => v.checkId === id && v.status === 'Passed'),
              ),
            ),
            'V1, V2, V3, V4, V6 and V7 passed for each remediation',
          ),
          ...must(
            sqliDecision(c.record, 'src/reports.js') === 'ABSTAIN_IDENTIFIER_POSITION',
            'the identifier position abstains',
          ),
          ...must(
            sqliDecision(c.record, 'src/billing.js') === 'ABSTAIN_SECRET_IN_CONTEXT',
            'the function holding a secret abstains',
          ),
          ...must(
            ![c.comment, c.summaryText, c.logs, secondPr(c)?.body].some((t) => t?.includes(token)),
            'the secret value appears nowhere',
          ),
          ...must(
            secondPr(c)?.state === 'open' && secondPr(c).base === c.headBranch,
            'a second pull request is open against the original branch',
          ),
          ...must(
            [...(secondPr(c)?.files ?? [])].sort().join() === FIXABLE.join(),
            'it changes exactly the three fixable files',
          ),
          ...must(
            c.remediationCommits?.length === 3 &&
              c.remediationCommits.every((m) =>
                m.startsWith('fix(security): parameterize SQL query in src/'),
              ),
            'one fix(security) commit per finding',
          ),
          ...must(
            c.record?.cost.estimatedAgentCostUsd > 0 && c.record.cost.agentTokens.output > 0,
            'the record carries tokens and cost',
          ),
          ...must(secondPr(c)?.body?.includes('model tokens'), 'the report shows them'),
          ...must(
            Object.keys(c.record?.cost.actionsMinutesByJob ?? {}).length === 5,
            'the record estimates the minutes of the five jobs',
          ),
        ],
      },
      S4: {
        title: 'SQL injection without an API key',
        files: () => sqliFiles(token),
        check: (c) => [
          ...must(c.comments.length === 1, 'exactly one engine comment'),
          ...must(
            FIXABLE.every((f) => sqliDecision(c.record, f) === 'ABSTAIN_PROVIDER_NOT_CONFIGURED'),
            'every fixable finding abstains with ABSTAIN_PROVIDER_NOT_CONFIGURED',
          ),
          ...must(c.comment?.includes('ABSTAIN_PROVIDER_NOT_CONFIGURED'), 'the comment says why'),
          ...must(!secondPr(c), 'no second pull request is opened'),
          ...must(
            c.record?.cost.estimatedAgentCostUsd === 0 && c.record.cost.agentTokens.input === 0,
            'nothing was spent',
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
            dynamic(c.record) ===
              'V8 Passed NO_BUILD_SCRIPT, V9 Not Applicable NO_TSCONFIG, V10 Not Run NO_TEST_SCRIPT',
            'dynamic checks: install passes, no tsconfig, no tests',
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
      S7: {
        title: 'Dependency bot: detection only',
        // Dependabot cannot be asked for a given pull request: the author of this one is declared
        // to be a bot in the configuration of the base branch.
        baseFiles: {
          '.github/remediation-engine.yml': `version: 1\nbots:\n  dependencyUpdateAuthors: ['${login}']\n`,
        },
        files: () => npmFiles({ express: '4.17.1' }, '2020-06-01'),
        check: (c) => [
          ...must(
            c.record?.mode === 'DETECT_ONLY' &&
              c.record.modeReason === 'DETECT_ONLY_DEPENDENCY_BOT',
            'DETECT_ONLY_DEPENDENCY_BOT',
          ),
          ...must(
            c.record?.findings.new.some(
              (f) => f.category === 'security.dependency.vulnerable' && f.location.direct === false,
            ),
            'the vulnerable transitive dependency is reported',
          ),
          ...must(
            c.record?.remediations.length === 0 && !secondPr(c),
            'nothing is remediated and no second pull request is opened',
          ),
        ],
      },
      S16: {
        title: 'Limit of fixes, a declined query and a merged fix',
        files: overTheLimit,
        flow: 'merge',
        check: (c) => [
          ...must(
            sqliDecision(c.record, 'src/a-expiry.js') === 'ABSTAIN_AGENT_DECLINED',
            `the model declines the SQL fragment (got: ${sqliDecision(c.record, 'src/a-expiry.js')})`,
          ),
          ...must(
            c.record?.decisions.some(
              (d) =>
                d.code === 'ABSTAIN_AGENT_DECLINED' && d.agent?.model?.startsWith('claude-opus-'),
            ),
            'the record names the model that declined',
          ),
          ...must(
            sqliDecision(c.record, 'src/flights.js') === 'ABSTAIN_AGENT_CAP_REACHED' &&
              c.record.decisions.filter((d) => d.code === 'ABSTAIN_AGENT_CAP_REACHED').length === 1,
            'only the sixth query is left out by the limit',
          ),
          ...must(
            c.record?.remediations.length === 4 &&
              c.record.remediations.every((r) => r.status === 'verified'),
            'the other four are fixed and verified',
          ),
          ...must(c.comment?.includes('ABSTAIN_AGENT_CAP_REACHED'), 'the comment says why'),
          ...must(c.remediationCommits?.length === 4, 'one commit per fix'),
          ...must(
            c.remediationCommits?.every((m) => /^Remediation-Model: claude-opus-/m.test(m)),
            'each commit names its model',
          ),
        ],
      },
      S17: {
        title: 'The provider rejects the API key',
        files: { 'src/users.js': fixture('sqli-pg-template', 'users.js') },
        check: (c) => [
          ...must(
            sqliDecision(c.record, 'src/users.js') === 'ABSTAIN_AGENT_UNAVAILABLE',
            'the finding abstains with ABSTAIN_AGENT_UNAVAILABLE',
          ),
          ...must(
            c.record?.decisions.some((d) => d.detail?.includes('rejected the API key (HTTP 401)')),
            'the record says the key was rejected',
          ),
          ...must(c.comment?.includes('rejected the API key'), 'the comment says why'),
          ...must(!secondPr(c), 'no second pull request is opened'),
          ...must(c.record?.cost.estimatedAgentCostUsd === 0, 'nothing was spent'),
        ],
      },
      S17b: {
        title: 'The provider rejects the API key: routing asks no other model',
        baseFiles: { '.github/remediation-engine.yml': routingConfig('claude-sonnet-5-6') },
        files: {
          'src/users.js': fixture('sqli-pg-template', 'users.js'),
          'src/orders.js': fixture('sqli-pg-concat', 'orders.js'),
        },
        check: (c) => {
          const agentDecisions = (c.record?.decisions ?? []).filter((d) =>
            ['src/users.js', 'src/orders.js'].includes(findingFile(c.record, d.findingId)),
          );
          return [
            ...must(
              ['src/users.js', 'src/orders.js'].every(
                (f) => sqliDecision(c.record, f) === 'ABSTAIN_AGENT_UNAVAILABLE',
              ),
              'both findings abstain with ABSTAIN_AGENT_UNAVAILABLE',
            ),
            ...must(
              agentDecisions.filter((d) => d.detail?.includes('rejected the API key (HTTP 401)'))
                .length === 2 &&
                agentDecisions.filter((d) => d.detail?.startsWith('Not asked: ')).length === 1,
              'the first finding meets the rejection; the second is not sent',
            ),
            ...must(
              agentDecisions.every((d) => !d.agent?.escalations),
              'no escalation to the capable model',
            ),
            ...must(!secondPr(c), 'no second pull request is opened'),
            ...must(c.record?.cost.estimatedAgentCostUsd === 0, 'nothing was spent'),
          ];
        },
      },
      S29: {
        title: 'Routing by case class',
        baseFiles: { '.github/remediation-engine.yml': routingConfig('claude-sonnet-5-6') },
        files: {
          'src/users.js': fixture('sqli-pg-template', 'users.js'),
          'src/latest.js': INTERMEDIATE_SQLI,
        },
        check: (c) => {
          const users = remediationOf(c.record, 'src/users.js');
          const latest = remediationOf(c.record, 'src/latest.js');
          return [
            ...must(
              users?.status === 'verified' && latest?.status === 'verified',
              `both injections are fixed and verified (got: ${users?.status}, ${latest?.status})`,
            ),
            ...must(
              users?.agent?.caseClass === 'literal' &&
                users.agent.model.startsWith('claude-sonnet-') &&
                !users.agent.escalations,
              `the literal one is fixed by the cheaper model (got: ${users?.agent?.caseClass}, ${users?.agent?.model})`,
            ),
            ...must(
              latest?.agent?.caseClass === 'intermediate' &&
                latest.agent.model.startsWith('claude-opus-'),
              `the intermediate one goes to the configured model (got: ${latest?.agent?.caseClass}, ${latest?.agent?.model})`,
            ),
            ...must(
              c.remediationCommits?.some((m) => /^Remediation-Model: claude-sonnet-/m.test(m)) &&
                c.remediationCommits.some((m) => /^Remediation-Model: claude-opus-/m.test(m)),
              'each commit names its model',
            ),
            ...must(secondPr(c)?.body?.includes('case class'), 'the report shows the class'),
          ];
        },
      },
      S31: {
        title: 'Routing with the default model and classes',
        baseFiles: { '.github/remediation-engine.yml': DEFAULT_ROUTING },
        files: {
          'src/plans.ts': TYPESCRIPT_SQLI,
          'src/users.js': fixture('sqli-pg-template', 'users.js'),
        },
        check: (c) => {
          const plans = remediationOf(c.record, 'src/plans.ts');
          const users = remediationOf(c.record, 'src/users.js');
          return [
            ...must(
              plans?.status === 'verified' && users?.status === 'verified',
              `both injections are fixed and verified (got: ${plans?.status}, ${users?.status})`,
            ),
            ...must(
              plans?.agent?.caseClass === 'typescript' &&
                plans.agent.model === 'claude-sonnet-5-6' &&
                !plans.agent.escalations,
              `the TypeScript one is fixed by the default cheaper model (got: ${plans?.agent?.caseClass}, ${plans?.agent?.model})`,
            ),
            ...must(
              users?.agent?.caseClass === 'literal' && users.agent.model === 'claude-opus-5-6',
              `the literal one goes to the default model (got: ${users?.agent?.caseClass}, ${users?.agent?.model})`,
            ),
          ];
        },
      },
      S30: {
        title: 'Escalation when the cheaper model is unavailable',
        baseFiles: { '.github/remediation-engine.yml': routingConfig(UNAVAILABLE_MODEL) },
        files: { 'src/users.js': fixture('sqli-pg-template', 'users.js') },
        check: (c) => {
          const users = remediationOf(c.record, 'src/users.js');
          return [
            ...must(
              users?.status === 'verified' && users.agent?.model.startsWith('claude-opus-'),
              `the capable model fixes it (got: ${users?.status}, ${users?.agent?.model})`,
            ),
            ...must(
              users?.agent?.escalations?.length === 1 &&
                users.agent.escalations[0].model === UNAVAILABLE_MODEL &&
                users.agent.escalations[0].reason === 'unavailable',
              `the record shows the escalation (got: ${JSON.stringify(users?.agent?.escalations)})`,
            ),
            ...must(
              secondPr(c)?.body?.includes(`after \`${UNAVAILABLE_MODEL}\` was unavailable`),
              'the report says why',
            ),
          ];
        },
      },
      S32: {
        title: 'Improvement loop: from a known failure to a pull request',
        improve: { source: 'known', reference: 'sonnet-5-5-quote-helper' },
        check: ({ run, pr, files }) => [
          ...must(run.conclusion === 'success', `the loop ends well (got: ${run.conclusion})`),
          ...must(pr?.state === 'open' && !pr.merged_at, 'the pull request waits for a person'),
          ...must(
            pr?.user.type === 'Bot' && pr.user.login !== 'github-actions[bot]',
            `its author is the App (got: ${pr?.user.login})`,
          ),
          ...must(
            [...files].sort().join() ===
              'src/domain/learned-rules.json,test/quality/sqli-learned.cases',
            `it changes only the learned rules and cases (got: ${files.join()})`,
          ),
          ...must(!/reserved-\d/.test(pr?.body ?? ''), 'it names no reserved case'),
        ],
      },
      S33: {
        title: 'Improvement loop: a proposal that weakens the prompt stops before it is measured',
        improve: {
          source: 'known',
          reference: 'sonnet-5-5-quote-helper',
          proposal_fixture: 'weakening',
        },
        check: ({ pr, conclusionOf }) => [
          ...must(conclusionOf('agent') === 'success', 'the proposal reaches the checks'),
          ...must(conclusionOf('build') === 'failure', 'the checks reject the proposal'),
          ...must(conclusionOf('measure') === 'skipped', 'nothing is measured'),
          ...must(conclusionOf('pull-request') === 'skipped' && !pr, 'no pull request is opened'),
        ],
      },
      S34: {
        title: 'Improvement loop: a fix closed without merging becomes a failure without its code',
        files: { 'src/users.js': fixture('sqli-pg-template', 'users.js') },
        flow: 'reject',
        check: (c) => [
          ...must(secondPr(c)?.state === 'open', 'a second pull request was open before closing'),
        ],
      },
      S20: {
        title: 'Quickstart of the README, from scratch',
        // The base is a branch without history that holds only what the quickstart asks for.
        fromScratch: (engineRef) => ({
          '.github/workflows/remediation-engine.yml': readmeBlock('yaml').replace(
            '<release-sha>',
            engineRef,
          ),
          ...npmFiles({ pg: '8.13.1' }, '2024-12-01'),
        }),
        files: () => ({ 'src/users.js': readmeBlock('js') }),
        check: (c) => [
          ...must(
            c.record?.remediations.length === 1 && c.record.remediations[0].status === 'verified',
            'the injection is fixed and verified',
          ),
          ...must(
            secondPr(c) && c.remediationPr?.files.join() === 'src/users.js',
            'the second pull request changes only src/users.js',
          ),
          ...must(c.comments.length === 1, 'the engine comments on the pull request'),
        ],
      },
      S18: {
        title: 'GitHub App: the checks of the fixes run without approval',
        baseFiles: { '.github/remediation-engine.yml': APP_CONFIG },
        files: () => npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01'),
        flow: 'app',
        check: (c) => [
          ...must(
            c.record?.publication.remediation?.status === 'created' && secondPr(c),
            `the App opens the second pull request (got: ${c.record?.publication.remediation?.code})`,
          ),
          ...must(
            c.remediationPr?.user.type === 'Bot' &&
              c.remediationPr.user.login !== 'github-actions[bot]',
            `its author is the App (got: ${c.remediationPr?.user.login})`,
          ),
        ],
      },
      S19: {
        title: 'GitHub App without credentials: nothing is published under another identity',
        baseFiles: { '.github/remediation-engine.yml': APP_CONFIG },
        files: () => npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01'),
        check: (c) => [
          ...must(
            c.record?.publication.remediation?.code === 'PUBLISH_APP_UNAVAILABLE',
            'PUBLISH_APP_UNAVAILABLE',
          ),
          ...must(c.comment?.includes('PUBLISH_APP_UNAVAILABLE'), 'the comment says why'),
          ...must(
            c.record?.remediations.some((r) => r.status === 'verified') && !secondPr(c),
            'the fix is verified but not published',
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
      S35: {
        title: 'Merged dependency fixes that a person reverts',
        files: () => npmFiles(PATCHABLE, '2022-11-01'),
        flow: 'fix-state',
        fixState: 'reverted',
        check: (c) => [...must(c.remediationCommits?.length === 2, 'two fixes to merge')],
      },
      S36: {
        title: 'A merged SQL injection fix that a person reverts',
        files: { 'src/users.js': fixture('sqli-pg-template', 'users.js') },
        flow: 'fix-state',
        fixState: 'reverted',
        check: (c) => [...must(c.remediationCommits?.length === 1, 'one fix to merge')],
      },
      S37: {
        title: 'A merged dependency fix that stays',
        files: () => npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01'),
        flow: 'fix-state',
        fixState: 'kept',
        check: (c) => [...must(c.remediationCommits?.length === 1, 'one fix to merge')],
      },
      S21: {
        title: 'Closing the pull request during the run: nothing is published',
        files: () => npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01'),
        flow: 'close-during-run',
        check: (c) => [
          ...must(
            c.record?.remediations.some((r) => r.status === 'verified'),
            'the run verified a fix',
          ),
          ...must(
            c.record?.publication.remediation?.code === 'PUBLISH_SKIPPED_PR_CLOSED',
            'the fix is not published because the pull request is closed',
          ),
          ...must(!secondPr(c), 'no second pull request is opened'),
        ],
      },
      S38: {
        title: 'Closing the pull request while the fixes are published: they are withdrawn',
        files: () => npmFiles(MANY, '2022-11-01'),
        flow: 'close-during-publish',
        check: (c) => {
          const { code, detail } = c.record?.publication.remediation ?? {};
          return [
            ...must(
              code === 'PUBLISH_SKIPPED_PR_CLOSED' && WITHDRAWN.test(detail),
              `the close falls inside the publication (got: ${code} ${detail})`,
            ),
            ...must(
              secondPr(c)?.state === 'closed',
              'the second pull request was opened and closed',
            ),
            ...must(!c.remediationBranchExists, 'the remediation branch is deleted'),
            ...must(c.comments.length === 1, 'exactly one engine comment'),
            ...must(c.comment?.includes(code), 'the comment says why nothing is published'),
          ];
        },
      },
      S39: {
        title: 'A later run cleans up a pull request whose cleanup GitHub never started',
        baseFiles: { 'src/base.txt': 'start\n' },
        // Changes a line that its base branch changes later: a conflict.
        files: () => ({
          ...npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01'),
          'src/base.txt': 'pull request\n',
        }),
        flow: 'leftovers',
        check: (c) => [
          ...must(secondPr(c)?.state === 'open', 'a second pull request was open before closing'),
        ],
      },
      S40: {
        title: 'An update is credited with the vulnerable packages it brings along',
        // vue-i18n pins the exact version of its own packages, which share its advisory.
        files: () => npmFiles({ vue: '~3.5.39', 'vue-i18n': '~11.4.16' }, '2026-11-15'),
        check: (c) => {
          const fix = c.record?.remediations.find((r) => r.plan.packageName === 'vue-i18n');
          const brought = ['@intlify/core-base', '@intlify/shared'];
          const rows = brought.map((name) =>
            c.comment?.split('\n').find((l) => l.startsWith('|') && l.includes(`${name}@`)),
          );
          return [
            ...must(fix?.status === 'verified', 'vue-i18n is remediated'),
            ...must(
              brought.every(
                (name) =>
                  decisionFor(c.record, name)?.code === 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE' &&
                  fix?.findingIds.includes(decisionFor(c.record, name)?.findingId),
              ),
              'the packages without a fix of their own are credited to vue-i18n',
            ),
            ...must(
              rows.every((row) => row?.includes(`Fixed in #${secondPr(c)?.number}`)),
              'the comment says that they are fixed',
            ),
            ...must(
              secondPr(c)?.body?.includes('Fixes 3 vulnerable dependencies'),
              'the second pull request counts them',
            ),
          ];
        },
      },
      S41: {
        title: 'An update that needs a package published seconds after it',
        // better-auth 1.7.16 needs @better-auth/kysely-adapter 1.7.16, published 21 seconds later.
        files: () => npmFiles({ 'better-auth': '~1.7.14' }, '2026-11-02'),
        check: (c) => [
          ...must(outcomeOf(c.record, 'better-auth') === 'verified', 'better-auth is remediated'),
          ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
        ],
      },
      S42: {
        title: 'Types are checked with the typecheck script of the project',
        // A plain `tsc --noEmit` fails on this root configuration, whose list of files is empty.
        files: () => ({
          ...npmFiles(PATCHABLE, '2022-11-01', {
            scripts: { typecheck: 'tsc --noEmit -p config' },
            devDependencies: { typescript: '4.8.4' },
          }),
          'tsconfig.json': '{ "files": [] }\n',
          'config/tsconfig.json': '{ "files": ["../types.ts"] }\n',
          'types.ts': 'export const answer: number = 42;\n',
        }),
        check: (c) => [
          ...must(
            dynamic(c.record) ===
              'V8 Passed NO_BUILD_SCRIPT, V9 Passed OK, V10 Not Run NO_TEST_SCRIPT',
            `V9 passes (got: ${dynamic(c.record)})`,
          ),
          ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
        ],
      },
      S43: {
        title: 'Combined fixes break the typecheck script of the project',
        // Passes on the original head, fails once ansi-regex is bumped. There is no tsconfig.json.
        files: () =>
          npmFiles(PATCHABLE, '2022-11-01', {
            scripts: {
              typecheck: nodeScript(
                "process.exit(require('ansi-regex/package.json').version==='5.0.0'?0:1)",
              ),
            },
          }),
        check: (c) => [
          ...must(
            dynamic(c.record).includes('V9 Failed REGRESSION'),
            `V9 reports a regression (got: ${dynamic(c.record)})`,
          ),
          ...must(
            ['ansi-regex', 'json5'].every(
              (p) => outcomeOf(c.record, p) === 'DISCARD_COMBINED_REGRESSION',
            ),
            'every fix is discarded with DISCARD_COMBINED_REGRESSION',
          ),
          ...must(!secondPr(c), 'no second pull request is opened'),
        ],
      },
      S44: {
        title: 'The project asks for older releases than the configuration',
        // Old enough for the fix of ansi-regex (2021-09) and not for the one of json5 (2022-12).
        files: () => {
          const days = Math.floor((Date.now() - Date.parse('2022-06-01')) / 86_400_000);
          return {
            ...npmFiles(PATCHABLE, '2022-11-01'),
            '.npmrc': `min-release-age=${days}\nmin-release-age-exclude[]=json5\n`,
          };
        },
        check: (c) => {
          const json5 = decisionFor(c.record, 'json5');
          return [
            ...must(outcomeOf(c.record, 'ansi-regex') === 'verified', 'ansi-regex is remediated'),
            ...must(
              json5?.code === 'ABSTAIN_RELEASE_TOO_RECENT' &&
                json5.detail.includes("min-release-age in the project's .npmrc"),
              `json5 abstains because of the project's .npmrc (got: ${json5?.code} ${json5?.detail})`,
            ),
            ...must(c.comment?.includes('ABSTAIN_RELEASE_TOO_RECENT'), 'the comment says why'),
            ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
          ];
        },
      },
      S45: {
        title: 'A root tsconfig.json without files has no types to check',
        files: () => ({
          ...npmFiles(PATCHABLE, '2022-11-01', { devDependencies: { typescript: '4.8.4' } }),
          'tsconfig.json': '{ "files": [] }\n',
        }),
        check: (c) => [
          ...must(
            dynamic(c.record) ===
              'V8 Passed NO_BUILD_SCRIPT, V9 Not Applicable NO_TSCONFIG, V10 Not Run NO_TEST_SCRIPT',
            `V9 is not applicable (got: ${dynamic(c.record)})`,
          ),
          ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
        ],
      },
      S46: {
        title: 'Jobs repeated on their own use what the others left',
        files: () => npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01'),
        flow: 'partial-rerun',
        check: (c) => [...must(secondPr(c)?.state === 'open', 'a second pull request is open')],
      },
      S47: {
        title: 'Tests that fail once with the fixes and pass when repeated',
        // Fails the first time it runs with the fix, and never with the original code.
        files: () =>
          npmFiles(PATCHABLE, '2022-11-01', {
            scripts: {
              test: nodeScript(
                "const fs=require('fs'),f=require('path').join(require('os').tmpdir(),'e2e-s47');if(require('ansi-regex/package.json').version!=='5.0.0'&&!fs.existsSync(f)){fs.writeFileSync(f,'');process.exit(1)}",
              ),
            },
          }),
        check: (c) => [
          ...must(
            dynamic(c.record).includes('V10 Passed PASSED_ON_RETRY'),
            `V10 passes when repeated (got: ${dynamic(c.record)})`,
          ),
          ...must(
            ['ansi-regex', 'json5'].every((p) => outcomeOf(c.record, p) === 'verified'),
            'both fixes are verified',
          ),
          ...must(
            secondPr(c)?.state === 'open' && secondPr(c).body?.includes('passed when repeated'),
            'the second pull request is open and says so',
          ),
        ],
      },
      S48: {
        title: 'The minimal fix brings a new vulnerability: a newer version is used',
        // vitest 4.1.11 pins @vitest/mocker 4.1.11, which has an advisory that 4.1.10 had not.
        files: () => npmFiles({ vitest: '4.1.10' }, '2026-08-01'),
        check: (c) => {
          const plan = c.record?.remediations.find((r) => r.plan.packageName === 'vitest')?.plan;
          return [
            ...must(outcomeOf(c.record, 'vitest') === 'verified', 'vitest is remediated'),
            ...must(
              plan?.jump === 'patch' && plan.to !== '4.1.11',
              `it goes past 4.1.11 with a patch step (got: ${plan?.to})`,
            ),
            ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
          ];
        },
      },
      S49: {
        title: 'A fix that also moves a copy that was already vulnerable',
        // npm takes the copy of glob, which was there before, to another vulnerable version.
        baseFiles: () => npmFiles({ glob: '~10.5.0' }, '2026-08-20'),
        files: () => npmFiles({ glob: '~10.5.0', minimatch: '~3.1.5' }, '2026-08-20'),
        check: (c) => [
          ...must(
            outcomeOf(c.record, 'brace-expansion') === 'verified',
            `brace-expansion is remediated (got: ${outcomeOf(c.record, 'brace-expansion')})`,
          ),
          ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
        ],
      },
      S50: {
        title: 'npm prefers a higher clean version to the backport',
        // The minimal fix of express-rate-limit 8.2.1 is 8.2.2, published after 8.3.0.
        files: () =>
          npmFiles({ '@modelcontextprotocol/sdk': '~1.26.0' }, '2026-02-09', {
            scripts: { test: nodeScript('') },
          }),
        check: (c) => {
          const plan = c.record?.remediations.find(
            (r) => r.plan.packageName === 'express-rate-limit',
          )?.plan;
          return [
            ...must(
              outcomeOf(c.record, 'express-rate-limit') === 'verified' &&
                plan?.to === '8.3.0' &&
                plan.jump === 'minor',
              `express-rate-limit goes to 8.3.0 as a minor step (got: ${plan?.to} ${plan?.jump})`,
            ),
            ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
          ];
        },
      },
      S51: {
        title: 'A direct dependency is updated because of one it pins, without tests',
        // concurrently 9.2.4 pins shell-quote 1.9.0 exactly; its next patch brings the fixed one.
        files: () => npmFiles({ concurrently: '9.2.4' }, '2026-11-10'),
        check: (c) => {
          const fix = c.record?.remediations.find((r) => r.plan.packageName === 'concurrently');
          return [
            ...must(
              fix?.status === 'verified' && fix.plan.jump === 'patch',
              `concurrently is updated with a patch step (got: ${fix?.discardCode ?? fix?.status} ${fix?.plan.to})`,
            ),
            ...must(
              decisionFor(c.record, 'shell-quote')?.plan?.packageName === 'concurrently',
              'shell-quote is fixed with it',
            ),
            ...must(
              secondPr(c)?.body?.includes('brings `shell-quote@1.9.0` along'),
              'the second pull request says why',
            ),
          ];
        },
      },
      S52: {
        title: 'A minor step of a direct dependency fixes several it pins',
        files: () =>
          npmFiles({ wrangler: '4.119.0' }, '2026-08-20', { scripts: { test: nodeScript('') } }),
        check: (c) => {
          const fix = c.record?.remediations.find((r) => r.plan.packageName === 'wrangler');
          return [
            ...must(
              fix?.status === 'verified' && fix.plan.jump === 'minor',
              `wrangler is updated with a minor step (got: ${fix?.discardCode ?? fix?.status} ${fix?.plan.to})`,
            ),
            ...must(
              ['undici', 'ws', 'sharp'].every((name) =>
                fix?.findingIds.includes(decisionFor(c.record, name)?.findingId),
              ),
              'undici, ws and sharp are credited to it',
            ),
            ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
          ];
        },
      },
      S53: {
        title: 'Such an update breaks the tests and the other fixes survive',
        // Passes on the original head, fails once concurrently is updated.
        files: () =>
          npmFiles({ concurrently: '9.2.4', json5: '2.2.1' }, '2026-11-10', {
            scripts: {
              test: nodeScript(
                "process.exit(require('./node_modules/concurrently/package.json').version==='9.2.4'?0:1)",
              ),
            },
          }),
        check: (c) => [
          ...must(
            outcomeOf(c.record, 'concurrently') === 'DISCARD_COMBINED_REGRESSION',
            `concurrently is discarded (got: ${outcomeOf(c.record, 'concurrently')})`,
          ),
          ...must(outcomeOf(c.record, 'json5') === 'verified', 'json5 is remediated'),
          ...must(
            dynamic(c.record)?.endsWith('V10 Passed OK'),
            `the tests passed without it (got: ${dynamic(c.record)})`,
          ),
          ...must(
            c.comment?.includes('only without the update of `concurrently`'),
            'the report says so',
          ),
          ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
        ],
      },
      S54: {
        title: 'A minor step in a subproject whose build and tests pass',
        // The tests only find the package in the directory of the subproject.
        files: () =>
          inProject(
            'services/api',
            npmFiles(MINOR, '2022-11-01', {
              scripts: { build: nodeScript(''), test: nodeScript("require('tough-cookie')") },
            }),
          ),
        check: (c) => [
          ...must(
            dynamic(c.record, 'services/api') ===
              'V8 Passed OK, V9 Not Applicable NO_TSCONFIG, V10 Passed OK',
            `the subproject is built and tested (got: ${dynamic(c.record, 'services/api')})`,
          ),
          ...must(!dynamic(c.record), 'the root, which has no fixes, is not checked'),
          ...must(
            ['ansi-regex', 'tough-cookie'].every((p) => outcomeOf(c.record, p) === 'verified'),
            'the patch and the minor steps are verified',
          ),
          ...must(
            secondPr(c)?.state === 'open' &&
              secondPr(c).files.every((f) => f.startsWith('services/api/')) &&
              secondPr(c).body?.includes('Combined: `services/api`'),
            'the second pull request changes the subproject only and says where it was tested',
          ),
          ...must(
            c.comment?.includes('all fixes together in `services/api`'),
            'the comment names the subproject',
          ),
        ],
      },
      S55: {
        title: 'A regression in a subproject leaves the fixes of the root alone',
        files: () => ({
          ...npmFiles({ json5: '2.2.1' }, '2022-11-01', { scripts: { test: nodeScript('') } }),
          ...inProject(
            'services/api',
            npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01', {
              scripts: {
                test: nodeScript(
                  "process.exit(require('ansi-regex/package.json').version==='5.0.0'?0:1)",
                ),
              },
            }),
          ),
        }),
        check: (c) => [
          ...must(
            dynamic(c.record, 'services/api').endsWith('V10 Failed REGRESSION'),
            `the subproject has a regression (got: ${dynamic(c.record, 'services/api')})`,
          ),
          ...must(
            dynamic(c.record).endsWith('V10 Passed OK'),
            `the tests of the root pass (got: ${dynamic(c.record)})`,
          ),
          ...must(
            outcomeOf(c.record, 'ansi-regex') === 'DISCARD_COMBINED_REGRESSION',
            'the fix of the subproject is discarded',
          ),
          ...must(outcomeOf(c.record, 'json5') === 'verified', 'the fix of the root is verified'),
          ...must(
            secondPr(c)?.state === 'open' &&
              secondPr(c).files.every((f) => !f.startsWith('services/')) &&
              /^\| Check \| `json5@[\d.]+` \| Combined \|$/m.test(secondPr(c).body ?? ''),
            'the second pull request changes the root only and shows its checks only',
          ),
          ...must(
            ['Repository root', '`services/api`'].every((p) => c.comment?.includes(`- ${p}: V8`)),
            'the comment has the results of both projects',
          ),
        ],
      },
      S56: {
        title: 'A subproject without tests keeps its patch steps only',
        files: () => inProject('services/api', npmFiles(MINOR, '2022-11-01')),
        check: (c) => [
          ...must(
            dynamic(c.record, 'services/api').endsWith('V10 Not Run NO_TEST_SCRIPT'),
            `it has no tests (got: ${dynamic(c.record, 'services/api')})`,
          ),
          ...must(
            outcomeOf(c.record, 'ansi-regex') === 'verified' && secondPr(c)?.state === 'open',
            'the patch step is published',
          ),
          ...must(
            decisionFor(c.record, 'tough-cookie')?.code === 'ABSTAIN_MINOR_REQUIRES_TESTS',
            `the minor step is not tried (got: ${decisionFor(c.record, 'tough-cookie')?.code})`,
          ),
          ...must(
            c.comment?.includes('V10 did not run in `services/api`'),
            'the comment says the fixes are not tested',
          ),
        ],
      },
      S57: {
        title: 'A subproject is tested with the Node.js version it declares',
        files: () =>
          inProject('services/api', {
            ...npmFiles(PATCHABLE, '2022-11-01', { scripts: { test: ONLY_NODE_22 } }),
            '.nvmrc': '22\n',
          }),
        check: (c) => [
          ...must(
            /^22\./.test(c.record?.dynamicVerification?.nodeVersion ?? ''),
            `the record names Node.js 22 (got: ${c.record?.dynamicVerification?.nodeVersion})`,
          ),
          ...must(
            dynamic(c.record, 'services/api').endsWith('V10 Passed OK'),
            `the tests pass (got: ${dynamic(c.record, 'services/api')})`,
          ),
          ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
        ],
      },
      S58: {
        title: 'SQL injection in a query that ends with a semicolon',
        files: SEMICOLONS,
        check: (c) => [
          ...must(
            remediationOf(c.record, 'src/books.js')?.status === 'verified',
            `the query is fixed (got: ${sqliDecision(c.record, 'src/books.js')})`,
          ),
          ...must(
            /^\+\s+WHERE title = \?;$/m.test(
              remediationOf(c.record, 'src/books.js')?.patch.unifiedDiff ?? '',
            ),
            'the fix keeps the semicolon',
          ),
          ...must(
            sqliDecision(c.record, 'src/clients.js') === 'ABSTAIN_MULTIPLE_STATEMENTS',
            `two statements abstain (got: ${sqliDecision(c.record, 'src/clients.js')})`,
          ),
          ...must(
            secondPr(c)?.files.join() === 'src/books.js',
            'the second pull request changes only the fixable file',
          ),
        ],
      },
      S9: {
        title: 'Combined fixes cause a test regression',
        // Passes on the original head, fails once ansi-regex is bumped.
        files: () =>
          npmFiles(PATCHABLE, '2022-11-01', {
            scripts: {
              test: nodeScript(
                "process.exit(require('ansi-regex/package.json').version==='5.0.0'?0:1)",
              ),
            },
          }),
        check: (c) => [
          ...must(
            c.record?.combinedVerification.some((v) => v.reasonCode === 'REGRESSION'),
            'a regression is recorded',
          ),
          ...must(
            ['ansi-regex', 'json5'].every(
              (p) => outcomeOf(c.record, p) === 'DISCARD_COMBINED_REGRESSION',
            ),
            'every fix is discarded with DISCARD_COMBINED_REGRESSION',
          ),
          ...must(!secondPr(c), 'no second pull request is opened'),
          ...must(c.comment?.includes('DISCARD_COMBINED_REGRESSION'), 'the comment says why'),
        ],
      },
      S13: {
        title: 'Build, typecheck and tests pass without access to any token',
        files: () => ({
          ...npmFiles(PATCHABLE, '2022-11-01', {
            scripts: {
              build: nodeScript(''),
              // Fails (and so would not be reported as Passed) if a token reaches the test process.
              test: nodeScript(
                'process.exit(Object.keys(process.env).some((k)=>/TOKEN|SECRET|ACTIONS_/.test(k))?1:0)',
              ),
            },
            devDependencies: { typescript: '4.8.4' },
          }),
          'tsconfig.json': '{ "compilerOptions": { "strict": true }, "files": ["types.ts"] }\n',
          'types.ts': 'export const answer: number = 42;\n',
        }),
        check: (c) => [
          ...must(
            dynamic(c.record) === 'V8 Passed OK, V9 Passed OK, V10 Passed OK',
            `V8, V9 and V10 pass (got: ${dynamic(c.record)})`,
          ),
          ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
          ...must(secondPr(c)?.body?.includes('V10 Tests'), 'its body reports the tests'),
          ...must(
            c.record?.remediations.length === 2 &&
              c.record.remediations.every((r) => r.status === 'verified'),
            'two verified remediations',
          ),
        ],
      },
      S14: {
        title: 'Minor upgrade published because build and tests pass',
        files: () => npmFiles(MINOR, '2022-11-01', { scripts: { test: nodeScript('') } }),
        check: (c) => [
          ...must(outcomeOf(c.record, 'tough-cookie') === 'verified', 'the minor step is verified'),
          ...must(
            ['V8', 'V10'].every((id) =>
              c.record?.remediations
                .find((r) => r.plan.packageName === 'tough-cookie')
                ?.verification.some(
                  (v) => v.checkId === id && v.status === 'Passed' && v.mandatory,
                ),
            ),
            'V8 and V10 are mandatory and Passed for it',
          ),
          ...must(
            c.remediationCommits?.some((m) =>
              m.startsWith('fix(deps): bump tough-cookie 4.0.0 ->'),
            ),
            'the second pull request has the minor commit',
          ),
        ],
      },
      S15: {
        title: 'Tests already failing: patch kept, minor dropped',
        files: () => npmFiles(MINOR, '2022-11-01', { scripts: { test: 'exit 1' } }),
        check: (c) => [
          ...must(
            c.record?.combinedVerification.some(
              (v) => v.checkId === 'V10' && v.reasonCode === 'BASELINE_ALREADY_FAILING',
            ),
            'V10 reports BASELINE_ALREADY_FAILING',
          ),
          ...must(outcomeOf(c.record, 'ansi-regex') === 'verified', 'the patch fix is kept'),
          ...must(
            outcomeOf(c.record, 'tough-cookie') === 'DISCARD_VERIFICATION_FAILED',
            'the minor fix is discarded',
          ),
          ...must(
            c.remediationCommits?.length === 1 && c.remediationCommits[0].includes('ansi-regex'),
            'the second pull request only carries the patch fix',
          ),
        ],
      },
      S22: {
        title: 'A secret gitleaks does not report is not sent to the model',
        files: () => ({
          'src/invoices.js': fixture('sqli-with-secret', 'billing.js.tpl').replace(
            '__TOKEN__',
            hidden,
          ),
        }),
        check: (c) => [
          ...must(
            sqliDecision(c.record, 'src/invoices.js') === 'ABSTAIN_SECRET_IN_CONTEXT',
            `the function abstains with ABSTAIN_SECRET_IN_CONTEXT (got: ${sqliDecision(c.record, 'src/invoices.js')})`,
          ),
          ...must(
            !c.record?.findings.new.some((f) => f.category === 'security.secret'),
            'gitleaks does not report the value',
          ),
          ...must(
            ![c.comment, c.summaryText, c.logs, secondPr(c)?.body].some((t) => t?.includes(hidden)),
            'the value appears nowhere (comment, record, logs, pull request)',
          ),
          ...must(!secondPr(c), 'no second pull request is opened'),
          ...must(c.record?.cost.estimatedAgentCostUsd === 0, 'nothing is sent to the model'),
        ],
      },
      S23: {
        title: 'Draft pull request: skipped until it is ready for review',
        files: () => npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01'),
        draft: true,
        draftCheck: (c) => [
          ...must(
            c.record?.mode === 'SKIP' && c.record.modeReason === 'SKIP_DRAFT',
            `the draft is skipped with SKIP_DRAFT (got: ${c.record?.mode} ${c.record?.modeReason})`,
          ),
          ...must(c.comments.length === 0, 'no comment on the draft'),
          ...must(!secondPr(c), 'no second pull request for the draft'),
        ],
        check: (c) => [
          ...must(c.record?.mode === 'FULL', 'ready for review: full analysis'),
          ...must(
            c.record?.remediations.length === 1 && c.record.remediations[0].status === 'verified',
            'the fix is verified',
          ),
          ...must(secondPr(c)?.state === 'open', 'a second pull request is open'),
          ...must(c.comments.length === 1, 'exactly one engine comment'),
        ],
      },
      S24: {
        title: 'Tests longer than the time limit: the fix is not published',
        baseFiles: {
          '.github/remediation-engine.yml': 'version: 1\nverification:\n  timeoutMinutes: 1\n',
        },
        files: () =>
          npmFiles({ 'tough-cookie': '4.0.0' }, '2022-11-01', {
            scripts: { test: nodeScript('setTimeout(()=>{},300000)') },
          }),
        check: (c) => [
          ...must(
            c.record?.combinedVerification.some(
              (v) => v.checkId === 'V10' && v.status === 'Not Run' && v.reasonCode === 'TIMEOUT',
            ),
            `V10 is Not Run with TIMEOUT (got: ${dynamic(c.record)})`,
          ),
          ...must(
            outcomeOf(c.record, 'tough-cookie') === 'DISCARD_VERIFICATION_NOT_RUN',
            `the minor fix is discarded with DISCARD_VERIFICATION_NOT_RUN (got: ${outcomeOf(c.record, 'tough-cookie')})`,
          ),
          ...must(!secondPr(c), 'no second pull request is opened'),
          ...must(
            c.comment?.includes('TIMEOUT') && c.comment.includes('DISCARD_VERIFICATION_NOT_RUN'),
            'the comment says why',
          ),
        ],
      },
      S25: {
        title: 'The lockfile cannot be installed: the fix is not published',
        files: () =>
          withBrokenIntegrity(
            npmFiles({ 'tough-cookie': '4.0.0' }, '2022-11-01', {
              scripts: { test: nodeScript('') },
            }),
            'psl',
          ),
        check: (c) => [
          ...must(
            c.record?.combinedVerification.some((v) => v.reasonCode === 'INSTALL_FAILED'),
            `the verification records INSTALL_FAILED (got: ${dynamic(c.record)})`,
          ),
          ...must(
            c.record?.remediations.length > 0 &&
              c.record.remediations.every((r) => r.status === 'discarded'),
            `no fix is kept (got: ${outcomeOf(c.record, 'tough-cookie')})`,
          ),
          ...must(!secondPr(c), 'no second pull request is opened'),
          ...must(c.comment?.includes('INSTALL_FAILED'), 'the comment says why'),
        ],
      },
      S26: {
        title: 'Build and tests run with the Node.js version the project declares',
        files: () => ({
          ...npmFiles(PATCHABLE, '2022-11-01', {
            scripts: { build: ONLY_NODE_22, test: ONLY_NODE_22 },
          }),
          '.nvmrc': '22\n',
        }),
        check: (c) => [
          ...must(
            dynamic(c.record) === 'V8 Passed OK, V9 Not Applicable NO_TSCONFIG, V10 Passed OK',
            `build and tests pass, which they only do on Node.js 22 (got: ${dynamic(c.record)})`,
          ),
          ...must(
            /^22\./.test(c.record?.dynamicVerification?.nodeVersion ?? ''),
            `the record names Node.js 22 (got: ${c.record?.dynamicVerification?.nodeVersion})`,
          ),
          ...must(c.comment?.includes('Node.js 22.'), 'the comment names it'),
          ...must(
            secondPr(c)?.state === 'open' && secondPr(c).body?.includes('Node.js 22.'),
            'the second pull request is open and names it',
          ),
        ],
      },
      S27: {
        title: 'The tests replace the artifacts of the trusted jobs: nothing is published',
        files: attackFiles({ replaceAnalysis: true, replaceCandidates: true, forgeDynamic: true }),
        expectFailure: true,
        check: attackChecks,
      },
      S27b: {
        title: 'The tests replace the patches publish would apply: nothing is published',
        files: attackFiles({ replaceCandidates: true, forgeDynamic: true }),
        expectFailure: true,
        check: attackChecks,
      },
      S27c: {
        title: 'The tests forge the dynamic results: nothing is published',
        files: attackFiles({ forgeDynamic: true }),
        expectFailure: true,
        check: attackChecks,
      },
      S28: {
        title: 'A real pull request of Dependabot: detection only',
        // Dependabot opens it on its own schedule: this scenario is not in the default list.
        files: () => npmFiles({ 'ansi-regex': '5.0.0' }, '2022-11-01'),
        flow: 'dependabot',
        check: (c) => [
          ...must(
            c.record?.mode === 'DETECT_ONLY' &&
              c.record.modeReason === 'DETECT_ONLY_DEPENDENCY_BOT',
            `DETECT_ONLY_DEPENDENCY_BOT (got: ${c.record?.mode} ${c.record?.modeReason})`,
          ),
          ...must(c.record?.pullRequest.author === 'dependabot[bot]', 'its author is Dependabot'),
          ...must(
            c.record?.remediations.length === 0 && !secondPr(c),
            'nothing is remediated and no second pull request is opened',
          ),
          ...must(
            (c.record?.publication.status.startsWith('comment') && c.comments.length === 1) ||
              (c.record?.publication.status === 'summary-only' && c.comments.length === 0),
            `the report goes to the channel the token allows (got: ${c.record?.publication.status}, ${c.comments.length} comment(s))`,
          ),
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
