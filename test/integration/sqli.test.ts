import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AnalysisArtifact, CandidatesArtifact } from '../../src/audit/index.ts';
import type { ProposalsArtifact } from '../../src/audit/index.ts';
import type { RunRecord, SqliPlan } from '../../src/domain/index.ts';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import type { ToolRunner } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { createLogger, schemaErrors } from '../../src/shared/index.ts';
import type { BuiltRepo } from '../helpers/repo-builder.ts';
import { buildRepo, lockWith } from '../helpers/repo-builder.ts';
import { FAKE_TOKEN } from '../helpers/records.ts';

/**
 * SQL injection remediation end to end with the real Opengrep and gitleaks and a fake model: the
 * HTTP layer under the SDK is replaced, everything else is the product (scenarios S3 and S4).
 */
const TOOLS_DIR =
  process.env['RE_TOOLS_DIR'] ?? join(homedir(), '.cache', 'remediation-engine', 'tools');

const FIXTURES = join(import.meta.dirname, '../fixtures/repos');
const headFile = (fixture: string, file: string): string =>
  readFileSync(join(FIXTURES, fixture, 'head', 'src', file), 'utf8');

const FILES = {
  'src/users.js': headFile('sqli-pg-template', 'users.js'),
  'src/orders.js': headFile('sqli-pg-concat', 'orders.js'),
  'src/products.js': headFile('sqli-mysql2-like', 'products.js'),
  'src/reports.js': headFile('sqli-identifier-position', 'reports.js'),
  'src/billing.js.tpl': headFile('sqli-with-secret', 'billing.js.tpl'),
};

const REWRITES: [string, string][] = [
  [
    'pool.query(`SELECT id, name FROM users WHERE id = ${id}`)',
    "pool.query('SELECT id, name FROM users WHERE id = $1', [id])",
  ],
  [
    'pool.query("SELECT id, total FROM orders WHERE customer = \'" + customer + "\'")',
    "pool.query('SELECT id, total FROM orders WHERE customer = $1', [customer])",
  ],
  [
    "db.query(`SELECT id, title FROM products WHERE title LIKE '%${term}%'`)",
    "db.query('SELECT id, title FROM products WHERE title LIKE ?', [`%${term}%`])",
  ],
];

/** Answers like the Messages API, rewriting whichever function it is sent. */
function fakeModel(rewrite: (code: string) => string) {
  const prompts: string[] = [];
  const models: string[] = [];
  const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      model: string;
      messages: { content: string }[];
    };
    const prompt = body.messages[0]?.content ?? '';
    prompts.push(prompt);
    models.push(body.model);
    const code = /<function [^>]*>\n([\s\S]*)\n<\/function>/.exec(prompt)?.[1] ?? '';
    return new Response(
      JSON.stringify({
        id: 'msg_fake',
        type: 'message',
        role: 'assistant',
        model: body.model,
        stop_reason: 'end_turn',
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'proposed',
              replacement: rewrite(code),
              rationale: 'Values are now parameters.',
              reason: '',
            }),
          },
        ],
        usage: { input_tokens: 1000, output_tokens: 200 },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  return { prompts, models, fetchImpl };
}

const correct = (code: string): string =>
  REWRITES.reduce((text, [from, to]) => text.replace(from, () => to), code);

function run(
  repo: BuiltRepo,
  mode: string,
  fetchImpl?: typeof fetch,
  key?: string,
  runner: ToolRunner = new ProcessToolRunner(),
) {
  return main(
    repo.env({
      INPUT_MODE: mode,
      RE_TOOLS_DIR: TOOLS_DIR,
      ...(key ? { ANTHROPIC_API_KEY: key } : {}),
    }),
    {
      log: createLogger(() => undefined),
      runner,
      ...(fetchImpl ? { fetchImpl } : {}),
    },
  );
}

const read = <T>(repo: BuiltRepo, file: string): T =>
  JSON.parse(readFileSync(join(repo.artifactDir, file), 'utf8')) as T;

function codesByFile(record: {
  findings: AnalysisArtifact['findings'];
  decisions: AnalysisArtifact['decisions'];
}): Record<string, string> {
  return Object.fromEntries(
    record.findings.new
      .filter((f) => f.category === 'security.sqli')
      .map((f) => {
        const d = record.decisions.find((x) => x.findingId === f.id);
        const file = 'filePath' in f.location ? f.location.filePath : '';
        return [file, d?.action === 'abstain' ? d.code : (d?.action ?? 'none')];
      }),
  );
}

async function pipeline(rewrite: (code: string) => string, key?: string, token?: string) {
  const repo = buildRepo('sqli-pg-template', { headFiles: FILES, ...(token ? { token } : {}) });
  const model = fakeModel(rewrite);
  expect(await run(repo, 'analyze')).toBe(0);
  expect(await run(repo, 'propose', model.fetchImpl, key)).toBe(0);
  expect(await run(repo, 'verify-static')).toBe(0);
  expect(await run(repo, 'publish')).toBe(0);
  const analysis = read<AnalysisArtifact>(repo, 'analysis.json');
  const proposals = read<ProposalsArtifact>(repo, 'proposals.json');
  const candidates = read<CandidatesArtifact>(repo, 'candidates.json');
  const record = read<RunRecord>(repo, 'remediation-run.json');
  expect(schemaErrors('analysis', analysis)).toEqual([]);
  expect(schemaErrors('proposals', proposals)).toEqual([]);
  expect(schemaErrors('candidates', candidates)).toEqual([]);
  expect(schemaErrors('remediation-run', record)).toEqual([]);
  return { repo, model, analysis, proposals, candidates, record };
}

describe('SQL injection remediation', () => {
  it('S3: verifies the three fixes and abstains on the identifier and the secret', async () => {
    const { repo, model, analysis, candidates, record } = await pipeline(correct, FAKE_TOKEN);
    expect(analysis.hasSqliCandidates).toBe(true);
    expect(codesByFile(record)).toEqual({
      'src/users.js': 'remediate',
      'src/orders.js': 'remediate',
      'src/products.js': 'remediate',
      'src/reports.js': 'ABSTAIN_IDENTIFIER_POSITION',
      'src/billing.js': 'ABSTAIN_SECRET_IN_CONTEXT',
    });

    // The function holding the secret never reaches the provider, nor any artifact.
    expect(model.prompts).toHaveLength(3);
    expect(model.prompts.join('\n')).not.toContain('invoices');
    expect(model.prompts.join('\n')).not.toContain(repo.token);
    for (const file of ['analysis.json', 'proposals.json', 'remediation-run.json']) {
      const text = readFileSync(join(repo.artifactDir, file), 'utf8');
      expect(text).not.toContain(repo.token);
      expect(text).not.toContain(FAKE_TOKEN);
    }

    expect(candidates.remediations.map((r) => r.status)).toEqual([
      'verified',
      'verified',
      'verified',
    ]);
    for (const r of candidates.remediations) {
      expect(r.verification.map((v) => `${v.checkId}:${v.status}`)).toEqual([
        'V1:Passed',
        'V2:Passed',
        'V3:Passed',
        'V4:Passed',
        'V5:Not Applicable',
        'V6:Passed',
        'V7:Passed',
      ]);
      expect(r.patch.changedLines).toBe(2);
      expect(r.commitMessage).toMatch(/^fix\(security\): parameterize SQL query in src\//);
      expect(r.agent).toMatchObject({ model: 'claude-opus-5-6' });
    }
    expect(record.cost.agentTokens).toEqual({ input: 3000, output: 600 });
    expect(record.cost.estimatedAgentCostUsd).toBeCloseTo((3000 * 4 + 600 * 20) / 1e6, 10);
    expect(readFileSync(join(repo.artifactDir, '..', 'summary.md'), 'utf8')).toContain(
      '3600 model tokens (~$0.02)',
    );
  });

  it('abstains on a secret that gitleaks does not report (ADR-031)', async () => {
    const missed = (
      JSON.parse(
        readFileSync(join(import.meta.dirname, '../fixtures/secrets/gitleaks-misses.json'), 'utf8'),
      ) as { values: string[] }
    ).values[0] as string;
    const { repo, model, record } = await pipeline(correct, FAKE_TOKEN, missed);
    // gitleaks itself does not see it: no secret finding comes from it.
    expect(record.findings.new.filter((f) => f.category === 'security.secret')).toEqual([]);
    expect(codesByFile(record)['src/billing.js']).toBe('ABSTAIN_SECRET_IN_CONTEXT');
    expect(model.prompts).toHaveLength(3);
    expect(model.prompts.join('\n')).not.toContain(repo.token);
    for (const file of ['analysis.json', 'proposals.json', 'remediation-run.json']) {
      expect(readFileSync(join(repo.artifactDir, file), 'utf8')).not.toContain(repo.token);
    }
  });

  it('checks a fix in the closest npm project above the file (ADR-050)', async () => {
    const repo = buildRepo('sqli-pg-template', {
      headFiles: {
        ...Object.fromEntries(
          Object.entries(lockWith({})).map(([path, text]) => [`api/${path}`, text]),
        ),
        'api/src/orders.js': FILES['src/orders.js'],
      },
    });
    const model = fakeModel(correct);
    expect(await run(repo, 'analyze')).toBe(0);
    expect(await run(repo, 'propose', model.fetchImpl, FAKE_TOKEN)).toBe(0);
    expect(await run(repo, 'verify-static')).toBe(0);
    const candidates = read<CandidatesArtifact>(repo, 'candidates.json');
    expect(schemaErrors('candidates', candidates)).toEqual([]);
    const projects = candidates.remediations.map((r) => {
      const plan = r.plan as SqliPlan;
      return [plan.filePath, plan.projectDir, r.status];
    });
    expect(projects.sort()).toEqual([
      ['api/src/orders.js', 'api', 'verified'],
      ['src/users.js', undefined, 'verified'],
    ]);
  });

  it('S4: without a key, reports the findings and calls nobody', async () => {
    const { model, proposals, candidates, record } = await pipeline(correct);
    expect(model.prompts).toEqual([]);
    expect(proposals.proposals.map((p) => p.attempts)).toEqual([0, 0, 0]);
    expect(candidates.remediations).toEqual([]);
    expect(codesByFile(record)).toMatchObject({
      'src/users.js': 'ABSTAIN_PROVIDER_NOT_CONFIGURED',
      'src/orders.js': 'ABSTAIN_PROVIDER_NOT_CONFIGURED',
      'src/products.js': 'ABSTAIN_PROVIDER_NOT_CONFIGURED',
    });
    expect(record.cost.estimatedAgentCostUsd).toBe(0);
  });

  it('discards answers that change more than the call or keep the injection', async () => {
    const { candidates } = await pipeline(
      (code) =>
        code.includes('FROM users')
          ? correct(code).replace('return res.rows[0];', 'return res.rows;')
          : code.includes('FROM orders')
            ? correct(code).replace(', [customer]', ', [customer.trim()]')
            : code,
      FAKE_TOKEN,
    );
    const byFile = Object.fromEntries(
      candidates.remediations.map((r) => [
        r.plan.kind === 'sqli' ? r.plan.filePath : '',
        {
          status: r.status,
          failed: r.verification.filter((v) => v.status === 'Failed').map((v) => v.checkId),
        },
      ]),
    );
    expect(byFile['src/users.js']).toMatchObject({ status: 'discarded' });
    expect(byFile['src/users.js']?.failed).toContain('V2');
    expect(byFile['src/orders.js']).toEqual({ status: 'discarded', failed: ['V4'] });
    expect(byFile['src/products.js']).toMatchObject({ status: 'discarded' });
  });
});

/** `latest` is a second injection in the file of `byId`, which no proposal of the test fixes. */
const TWO_QUERIES = `${FILES['src/users.js']}
async function latest(name) {
  return pool.query(\`SELECT id FROM users WHERE name = '\${name}'\`);
}
module.exports.latest = latest;
`;

/**
 * Runs the real tools, and adds one result to the scan of every patched file: what Opengrep would
 * report if the fix had left the injection there (V6) or brought another problem (V7).
 */
function withForgedResult(ruleId: string): ToolRunner {
  const real = new ProcessToolRunner();
  let scans = 0;
  return {
    run: async (cmd) => {
      const result = await real.run(cmd);
      const output = cmd.args.find((a) => a.startsWith('--sarif-output='))?.split('=')[1];
      // Each proposal is scanned twice: the file as it was, and patched.
      if (!output || ++scans % 2 === 1) return result;
      const sarif = JSON.parse(readFileSync(output, 'utf8')) as {
        runs: { results: { ruleId: string }[] }[];
      };
      const [first] = sarif.runs;
      const sibling = first?.results[0];
      if (!first || !sibling) throw new Error('the sibling query must still be reported');
      first.results.push({ ...sibling, ruleId });
      writeFileSync(output, JSON.stringify(sarif));
      return result;
    },
  };
}

describe('a discard after the pre-check, with routing (ADR-039)', () => {
  it.each([
    ['V6', 're.sqli.pg.string-concat', 'FINDING_STILL_PRESENT'],
    ['V7', 're.xss.dom-sink', 'NEW_FINDING'],
  ])(
    '%s discards the proposal of the cheaper model and the capable one is not asked',
    async (checkId, ruleId, reasonCode) => {
      const repo = buildRepo('sqli-pg-template', {
        baseFiles: {
          '.github/remediation-engine.yml':
            'version: 1\nagent:\n  routing:\n    enabled: true\n    model: claude-sonnet-5-6\n    classes: [literal]\ncodeRemediation:\n  sqli:\n    maxPerPullRequest: 1\n',
        },
        headFiles: { 'src/users.js': TWO_QUERIES },
      });
      const model = fakeModel(correct);
      expect(await run(repo, 'analyze')).toBe(0);
      expect(await run(repo, 'propose', model.fetchImpl, FAKE_TOKEN)).toBe(0);
      expect(await run(repo, 'verify-static', undefined, undefined, withForgedResult(ruleId))).toBe(
        0,
      );
      expect(await run(repo, 'publish')).toBe(0);

      // The answer passes the pre-check (V2–V4), so it is final: one request, to one model.
      expect(model.models).toEqual(['claude-sonnet-5-6']);
      const record = read<RunRecord>(repo, 'remediation-run.json');
      expect(schemaErrors('remediation-run', record)).toEqual([]);
      const [remediation] = record.remediations;
      expect(record.remediations).toHaveLength(1);
      expect(remediation).toMatchObject({
        status: 'discarded',
        agent: { model: 'claude-sonnet-5-6', caseClass: 'literal' },
      });
      expect(remediation?.agent?.escalations).toBeUndefined();
      const status = Object.fromEntries(
        (remediation?.verification ?? []).map((v) => [v.checkId, v]),
      );
      expect(status[checkId]).toMatchObject({ status: 'Failed', reasonCode });
      for (const passed of ['V1', 'V2', 'V3', 'V4']) {
        expect(status[passed]?.status, passed).toBe('Passed');
      }
    },
  );
});
