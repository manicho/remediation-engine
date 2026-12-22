import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classChanges,
  hasSecretLiteral,
  looksLikeSecret,
  secretCandidates,
  shannonEntropy,
} from '../../src/shared/secret-literals.ts';
import { SQLI_CASES, sourceOf } from '../quality/sqli-cases.ts';
import { SQLI_HARD_CASES } from '../quality/sqli-hard-cases.ts';

const MISSES = (
  JSON.parse(
    readFileSync(join(import.meta.dirname, '../fixtures/secrets/gitleaks-misses.json'), 'utf8'),
  ) as { values: string[] }
).values;

/** A small deterministic generator, so that the sample is the same on every run. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const WORDS = ['password', 'secret', 'token', 'admin', 'client', 'server', 'value', 'session'];

describe('own secret detector (ADR-031)', () => {
  it('computes entropy and class changes', () => {
    expect(shannonEntropy('aaaa')).toBe(0);
    expect(shannonEntropy('abcd')).toBe(2);
    expect(classChanges('aA1-')).toBe(1);
    expect(classChanges('abcdef')).toBe(0);
  });

  it(`flags every value gitleaks did not report (${MISSES.length})`, () => {
    expect(MISSES.length).toBeGreaterThan(30);
    for (const v of MISSES) {
      expect(hasSecretLiteral('a.js', `const apiKey = "${v}";`), v).toBe(true);
      expect(hasSecretLiteral('a.ts', `call(\`Bearer ${v}\`);`), v).toBe(true);
      expect(hasSecretLiteral('a.js', `const url = 'postgres://app:${v}@db:5432/app';`), v).toBe(
        true,
      );
    }
  });

  it('flags random values of 32 characters with a common word in them', () => {
    const next = prng(1);
    const pick = (s: string): string => s.charAt(Math.floor(next() * s.length));
    const values = Array.from({ length: 2000 }, () => {
      const word = WORDS[Math.floor(next() * WORDS.length)] as string;
      const at = Math.floor(next() * (32 - word.length));
      const rand = Array.from({ length: 32 - word.length }, () => pick(ALNUM)).join('');
      return rand.slice(0, at) + word + rand.slice(at);
    });
    const missed = values.filter((v) => !looksLikeSecret(v));
    expect(missed.length / values.length).toBeLessThan(0.005);
  });

  it('flags base64, base64url and hexadecimal keys', () => {
    const next = prng(2);
    const bytes = (n: number): Buffer =>
      Buffer.from(Array.from({ length: n }, () => Math.floor(next() * 256)));
    for (let i = 0; i < 200; i++) {
      expect(looksLikeSecret(bytes(24).toString('base64'))).toBe(true);
      expect(looksLikeSecret(bytes(24).toString('base64url'))).toBe(true);
    }
    // Hexadecimal has at most 4 bits per character: most 40-character keys reach 3.5.
    const hex = Array.from({ length: 200 }, () => bytes(20).toString('hex'));
    expect(hex.filter(looksLikeSecret).length).toBeGreaterThan(180);
  });

  it('does not flag short literals, identifiers, paths or SQL', () => {
    const code = [
      "import { pool } from '../../common/src/alliance-db';",
      "const mod = require('@scope/protocol/coding-workspace-review');",
      "const table = 'coding_workspace_review_batches';",
      "const route = '/products/updateProductDescription';",
      "const page = './template/seller/fourth.html';",
      'const q = `SELECT b.*, board."workspaceId" FROM boards b WHERE r.response->>\'submissionDigest\' = $3`;',
      "const short = 'a1B2c3';",
      "const name = 'updateProductDescriptionHandler';",
    ].join('\n');
    expect(secretCandidates('a.ts', code)).toEqual([]);
  });

  it('does not flag the functions of the quality set', () => {
    for (const c of [...SQLI_CASES, ...SQLI_HARD_CASES]) {
      expect(secretCandidates(c.file, sourceOf(c)), c.id).toEqual([]);
    }
  });

  it('flags an alphabet constant: the accepted cost of not sending a secret', () => {
    const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    expect(hasSecretLiteral('a.js', `const CHARS = '${alphabet}';`)).toBe(true);
  });
});
