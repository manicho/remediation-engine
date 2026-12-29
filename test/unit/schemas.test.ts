import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

const dir = join(import.meta.dirname, '../../schemas');
const load = (file: string): object => JSON.parse(readFileSync(join(dir, file), 'utf8'));

const ajv = new Ajv2020({ strict: true, allErrors: true });
ajv.addSchema(load('common.v1.schema.json'));
const validators = new Map<string, ValidateFunction>();
const compile = (file: string): ValidateFunction => {
  let v = validators.get(file);
  if (!v) {
    v = ajv.compile(load(file));
    validators.set(file, v);
  }
  return v;
};
const files = readdirSync(dir).filter(
  (f) => f.endsWith('.v1.schema.json') && f !== 'common.v1.schema.json',
);

describe('JSON schemas v1', () => {
  it('ships the expected schemas', () => {
    expect(files.sort()).toEqual([
      'analysis.v1.schema.json',
      'candidates.v1.schema.json',
      'config.v1.schema.json',
      'dynamic-results.v1.schema.json',
      'proposals.v1.schema.json',
      'remediation-fix-states.v1.schema.json',
      'remediation-outcome.v1.schema.json',
      'remediation-run.v1.schema.json',
    ]);
  });

  it.each(files)('%s compiles under strict Ajv (draft 2020-12)', (file) => {
    expect(() => compile(file)).not.toThrow();
  });

  const validate = (name: string, data: unknown) => compile(`${name}.v1.schema.json`)(data);

  it('config: accepts the minimal document and rejects unknown keys or out-of-range values', () => {
    expect(validate('config', { version: 1 })).toBe(true);
    expect(validate('config', { version: 1, dependencies: { minReleaseAgeDays: 7 } })).toBe(true);
    expect(validate('config', { version: 2 })).toBe(false);
    expect(validate('config', { version: 1, unknown: true })).toBe(false);
    expect(validate('config', { version: 1, dependencies: { minReleaseAgeDays: 99 } })).toBe(false);
    expect(
      validate('config', { version: 1, codeRemediation: { sqli: { maxPerPullRequest: 6 } } }),
    ).toBe(false);
  });

  it('fix states: a reason exactly when the state is not determined', () => {
    const record = (fix: object) => ({
      schemaVersion: '1.0.0',
      repository: 'o/r',
      recordedAt: '2026-12-23T00:00:00.000Z',
      run: { id: '1' },
      originalPullRequest: 7,
      originalOutcome: 'merged',
      headSha: 'a'.repeat(40),
      complete: true,
      fixes: [
        {
          remediationPullRequest: 9,
          remediatorId: 'npm-dependency',
          findingIds: [],
          runId: '1',
          engineVersion: '1.3.0',
          ...fix,
        },
      ],
    });
    const ok = (fix: object) => validate('remediation-fix-states', record(fix));
    expect(ok({ state: 'kept' })).toBe(true);
    expect(ok({ state: 'undetermined', reason: 'changed' })).toBe(true);
    expect(ok({ state: 'undetermined' })).toBe(false);
    expect(ok({ state: 'reverted', reason: 'changed' })).toBe(false);
    expect(ok({ state: 'undetermined', reason: 'free text' })).toBe(false);
    expect(ok({ state: 'kept', filePath: 'src/a.js' })).toBe(false);
  });

  it('outcome: a record written by version 1.2.0 is still valid', () => {
    const file = join(import.meta.dirname, '../fixtures/recorded/remediation-outcome-1.2.0.json');
    expect(validate('remediation-outcome', JSON.parse(readFileSync(file, 'utf8')))).toBe(true);
  });

  it('artifacts: require their schemaVersion and key fields', () => {
    expect(validate('analysis', { schemaVersion: '1.0.0', mode: 'FULL' })).toBe(false);
    expect(validate('proposals', { schemaVersion: '1.0.0', proposals: [] })).toBe(false);
    expect(
      validate('proposals', { schemaVersion: '1.0.0', headSha: 'a'.repeat(40), proposals: [] }),
    ).toBe(true);
    expect(validate('candidates', { schemaVersion: '1.0.0', remediations: [] })).toBe(false);
    expect(
      validate('candidates', {
        schemaVersion: '1.0.0',
        headSha: 'a'.repeat(40),
        remediations: [],
        combinedVerification: [],
        manifest: { patches: {}, combinedPatchSha256: 'b'.repeat(64) },
      }),
    ).toBe(true);
    const check = (checkId: string) => ({
      checkId,
      status: 'Passed',
      reasonCode: 'OK',
      durationMs: 1,
    });
    const dynamic = (ids: string[], extra: object = {}) => ({
      schemaVersion: '1.0.0',
      headSha: 'a'.repeat(40),
      combinedPatchSha256: 'b'.repeat(64),
      projects: [{ checks: ids.map(check) }],
      ...extra,
    });
    expect(validate('dynamic-results', dynamic(['V8', 'V9', 'V10']))).toBe(true);
    expect(
      validate('dynamic-results', dynamic(['V8', 'V9', 'V10'], { nodeVersion: '22.11.0' })),
    ).toBe(true);
    // The version is the only value the job reports besides codes: digits and dots, nothing else.
    expect(
      validate('dynamic-results', dynamic(['V8', 'V9', 'V10'], { nodeVersion: '22.11.0 @all' })),
    ).toBe(false);
    // Each check exactly once, and nothing else: no patch, no free text.
    expect(validate('dynamic-results', dynamic(['V8', 'V8', 'V8']))).toBe(false);
    expect(validate('dynamic-results', dynamic(['V8', 'V9']))).toBe(false);
    expect(validate('dynamic-results', dynamic(['V8', 'V9', 'V10'], { patch: 'x' }))).toBe(false);
    const all = ['V8', 'V9', 'V10'];
    const projects = (...p: object[]) => validate('dynamic-results', dynamic([], { projects: p }));
    expect(projects({ checks: all.map((id) => ({ ...check(id), summary: '@everyone' })) })).toBe(
      false,
    );
    // Several projects, in a known order: not even their names come from the job.
    const checks = all.map(check);
    expect(projects({ checks }, { checks, withoutParentUpdates: true })).toBe(true);
    expect(projects({ checks, projectDir: 'app' })).toBe(false);
    expect(projects({ checks, withoutParentUpdates: false })).toBe(false);
    expect(projects()).toBe(false);
    expect(validate('dynamic-results', { ...dynamic([]), projects: undefined, checks })).toBe(
      false,
    );
    expect(validate('remediation-run', { schemaVersion: '1.0.0' })).toBe(false);
  });
});
