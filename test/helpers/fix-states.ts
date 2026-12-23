import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { DependencyPlan, FixStatesRecord, SqliPlan } from '../../src/domain/index.ts';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { createLogger, schemaErrors } from '../../src/shared/index.ts';
import { FEATURE, FakeGitHub, ORIGINAL } from './fake-github.ts';
import { FAKE_TOKEN } from './records.ts';

export const FILE = 'src/users.js';
export const VULNERABLE = 'pool.query(`SELECT * FROM users WHERE id = ${id}`)';
export const FIXED = "pool.query('SELECT * FROM users WHERE id = $1', [id])";
export const VULNERABLE_NAME = "pool.query(`SELECT * FROM users WHERE name = '${name}'`)";
export const FIXED_NAME = "pool.query('SELECT * FROM users WHERE name = $1', [name])";
export const source = (byId: string, byName = VULNERABLE_NAME) => `'use strict';
const { Pool } = require('pg');
const pool = new Pool();

async function findUser(id) {
  const res = await ${byId};
  return res.rows[0];
}

async function findByName(name) {
  const res = await ${byName};
  return res.rows;
}

module.exports = { findUser, findByName };
`;
export const sqli = (filePath = FILE) =>
  ({ kind: 'sqli', driver: 'pg', filePath, callRange: { start: 0, end: 0, line: 6 } }) as SqliPlan;

export const lock = (packages: Record<string, string>, root: Record<string, string> = {}) =>
  `${JSON.stringify(
    {
      lockfileVersion: 3,
      packages: {
        '': { dependencies: root },
        ...Object.fromEntries(Object.entries(packages).map(([k, version]) => [k, { version }])),
      },
    },
    null,
    2,
  )}\n`;
export const LOCK = 'package-lock.json';
export const dep = (packageName: string, from: string, to: string, projectDir = '') =>
  ({
    kind: 'dependency',
    packageName,
    from,
    to,
    projectDir,
    jump: 'patch',
    direct: true,
    style: 'caret',
    advisories: ['GHSA-aaaa-bbbb-cccc'],
  }) as unknown as DependencyPlan;
export const json5 = (version: string) =>
  lock({ 'node_modules/json5': version }, { json5: '^2.2.1' });

/** Runs `cleanup` as GitHub does when the original pull request ends. */
export async function close(
  gh: FakeGitHub,
  event: { merged?: boolean; fork?: boolean; headSha?: string } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 're-fix-states-'));
  const eventPath = join(dir, 'event.json');
  writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: {
        number: ORIGINAL,
        user: { login: 'alice' },
        merged: event.merged ?? false,
        head: {
          sha: event.headSha ?? gh.head,
          ref: FEATURE,
          repo: { full_name: event.fork ? 'x/r' : 'o/r' },
        },
        base: { sha: 'b'.repeat(40), ref: 'main' },
      },
    }),
  );
  const logs: string[] = [];
  gh.calls.length = 0;
  const code = await main(
    {
      INPUT_MODE: 'cleanup',
      'INPUT_ARTIFACT-DIR': dir,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_RUN_ID: '43',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
      GITHUB_TOKEN: FAKE_TOKEN,
    },
    {
      log: createLogger((l) => logs.push(l)),
      runner: new ProcessToolRunner(),
      fetchImpl: gh.fetchImpl,
    },
  );
  const read = (file: string) =>
    existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : undefined;
  const text = read('remediation-fix-states.json');
  const record = text ? (JSON.parse(text) as FixStatesRecord) : undefined;
  if (record) expect(schemaErrors('remediation-fix-states', record)).toEqual([]);
  const outcome = JSON.parse(read('remediation-outcome.json') ?? 'null');
  if (outcome) expect(schemaErrors('remediation-outcome', outcome)).toEqual([]);
  return {
    code,
    text,
    record,
    outcome,
    logs,
    summary: read('summary.md') ?? '',
    states: record?.fixes.map((f) => (f.reason ? `${f.state}: ${f.reason}` : f.state)),
  };
}

/** A pull request whose SQL injection was fixed and merged. */
export function mergedSqli(method?: Parameters<FakeGitHub['merge']>[1]): FakeGitHub {
  const gh = new FakeGitHub({ [FILE]: source(VULNERABLE) });
  gh.merge(gh.openFix([{ files: { [FILE]: source(FIXED) }, plan: sqli() }]), method);
  return gh;
}
export function mergedJson5(): FakeGitHub {
  const gh = new FakeGitHub({ [LOCK]: json5('2.2.1') });
  gh.merge(
    gh.openFix([{ files: { [LOCK]: json5('2.2.2') }, plan: dep('json5', '2.2.1', '2.2.2') }]),
  );
  return gh;
}
