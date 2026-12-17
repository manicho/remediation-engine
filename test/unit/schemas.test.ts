import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

const dir = join(import.meta.dirname, '../../schemas');
const load = (file: string): object => JSON.parse(readFileSync(join(dir, file), 'utf8'));

const ajv = new Ajv2020({ strict: true, allErrors: true });
const validators = new Map<string, ValidateFunction>();
const compile = (file: string): ValidateFunction => {
  let v = validators.get(file);
  if (!v) {
    v = ajv.compile(load(file));
    validators.set(file, v);
  }
  return v;
};
const files = readdirSync(dir).filter((f) => f.endsWith('.v1.schema.json'));

describe('JSON schemas v1', () => {
  it('ships the six expected schemas', () => {
    expect(files.sort()).toEqual([
      'analysis.v1.schema.json',
      'candidates.v1.schema.json',
      'config.v1.schema.json',
      'dynamic-results.v1.schema.json',
      'proposals.v1.schema.json',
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

  it('artifacts: require their schemaVersion and key fields', () => {
    expect(validate('analysis', { schemaVersion: '1.0.0', mode: 'FULL' })).toBe(true);
    expect(validate('analysis', { schemaVersion: '1.0.0', mode: 'OTHER' })).toBe(false);
    expect(validate('proposals', { schemaVersion: '1.0.0', proposals: [] })).toBe(true);
    expect(validate('candidates', { schemaVersion: '1.0.0', candidates: [] })).toBe(true);
    expect(validate('dynamic-results', { schemaVersion: '1.0.0', results: [] })).toBe(true);
    expect(validate('dynamic-results', { schemaVersion: '2.0.0', results: [] })).toBe(false);
    expect(
      validate('remediation-run', {
        schemaVersion: '1.0.0',
        engine: { version: '0.0.0' },
        run: {},
        repository: 'owner/repo',
        mode: 'DETECT_ONLY',
      }),
    ).toBe(true);
    expect(validate('remediation-run', { schemaVersion: '1.0.0' })).toBe(false);
  });
});
