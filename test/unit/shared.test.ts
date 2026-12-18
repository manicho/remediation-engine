import { afterEach, describe, expect, it } from 'vitest';
import {
  EngineError,
  assertSchema,
  clearRegisteredSecrets,
  createLogger,
  maskText,
  registerSecret,
  registerSecretsFromEnv,
  schemaErrors,
  sha256Hex,
  stableStringify,
} from '../../src/shared/index.ts';

afterEach(() => clearRegisteredSecrets());

describe('masking', () => {
  it('masks registered secrets and well-known token shapes', () => {
    registerSecret('hunter2-super-secret');
    const text = `a hunter2-super-secret b ghp_${'a'.repeat(30)} c ${'AKIA' + 'ABCDEFGHIJKLMNOP'}`;
    const masked = maskText(text);
    expect(masked).not.toContain('hunter2');
    expect(masked).not.toContain('ghp_');
    expect(masked).not.toContain('AKIA');
    expect(masked).toContain('***');
  });

  it('registers sensitive environment variables by name only', () => {
    registerSecretsFromEnv({ MY_API_KEY: 'value-123456', HARMLESS: 'visible-value' });
    expect(maskText('value-123456 visible-value')).toBe('*** visible-value');
  });

  it('ignores very short values to avoid masking everything', () => {
    registerSecret('ab');
    expect(maskText('abab')).toBe('abab');
  });

  it('masks private key blocks', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----';
    expect(maskText(`x ${pem} y`)).toBe('x *** y');
  });
});

describe('logger', () => {
  it('masks every line and escapes workflow commands', () => {
    registerSecret('topsecretvalue');
    const lines: string[] = [];
    const log = createLogger((l) => lines.push(l));
    log.error('bad topsecretvalue\nnext');
    expect(lines[0]).toBe('::error::bad ***%0Anext');
  });

  it('groups and always closes the group', async () => {
    const lines: string[] = [];
    const log = createLogger((l) => lines.push(l));
    await expect(log.group('g', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(lines).toEqual(['::group::g', '::endgroup::']);
  });
});

describe('hashing', () => {
  it('stableStringify is independent of key order', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe(
      stableStringify({ a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 }),
    );
    expect(sha256Hex('abc')).toHaveLength(64);
  });
});

describe('schemas', () => {
  it('schemaErrors lists readable problems and assertSchema fails closed', () => {
    expect(schemaErrors('config', { version: 1 })).toEqual([]);
    expect(schemaErrors('config', { version: 2 }).length).toBeGreaterThan(0);
    expect(() => assertSchema('config', { version: 2 })).toThrow(EngineError);
    try {
      assertSchema('config', { version: 1, bogus: true });
    } catch (e) {
      expect((e as EngineError).code).toBe('ARTIFACT_SCHEMA_INVALID');
    }
  });
});
