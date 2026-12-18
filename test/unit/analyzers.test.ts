import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RuleCatalog,
  computeLockfileDelta,
  mapGitleaksSarif,
  mapOpengrepSarif,
  mapOsvJson,
  normalizeSarifPath,
  parseLockfile,
  parseSarif,
} from '../../src/analyzers/index.ts';
import type { AnalyzerInput } from '../../src/analyzers/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';

const recorded = (name: string): string =>
  readFileSync(join(import.meta.dirname, '../fixtures/recorded', name), 'utf8');
const RULES = join(import.meta.dirname, '../../rules/javascript-typescript');
const head = { sha: 'a'.repeat(40), role: 'head' as const };
const input = (config = DEFAULT_CONFIG): AnalyzerInput => ({
  workspaceDir: '/work',
  revision: head,
  config,
});

describe('SARIF parsing', () => {
  it('normalizes paths and refuses escapes', () => {
    expect(normalizeSarifPath('./src/a.ts', '/work')).toBe('src/a.ts');
    expect(normalizeSarifPath('/work/src/a.ts', '/work')).toBe('src/a.ts');
    expect(normalizeSarifPath('file:///work/src/a%20b.ts', '/work')).toBe('src/a b.ts');
    expect(normalizeSarifPath('../etc/passwd', '/work')).toBeUndefined();
    expect(normalizeSarifPath('/etc/passwd', '/work')).toBeUndefined();
  });

  it('rejects malformed or unsupported documents', () => {
    expect(() => parseSarif('nope', '/w')).toThrow(/invalid SARIF/);
    expect(() => parseSarif('{"version":"2.0.0","runs":[]}', '/w')).toThrow(/unsupported/);
  });
});

describe('rule pack catalog', () => {
  it('loads every rule with a valid category and severity', async () => {
    const catalog = await RuleCatalog.load(RULES);
    expect(catalog.size).toBeGreaterThanOrEqual(10);
    expect(catalog.resolve('some.dir.re.sqli.pg.template-literal')?.patternId).toBe(
      'sqli.pg.template-literal',
    );
    expect(catalog.resolve('re.xss.dom-sink')?.category).toBe('security.xss');
    expect(catalog.resolve('re.xss.dom-sink')?.remediable).toBe(false);
    expect(catalog.resolve('unrelated.rule')).toBeUndefined();
  });

  it('marks only the four allow-listed SQLi patterns as remediable', async () => {
    const catalog = await RuleCatalog.load(RULES);
    const ids = ['sqli.pg', 'sqli.mysql2'].flatMap((p) =>
      ['template-literal', 'string-concat'].map((k) => `re.${p}.${k}`),
    );
    for (const id of ids) expect(catalog.resolve(id)?.remediable, id).toBe(true);
    expect(catalog.resolve('re.command-injection.child-process-exec')?.remediable).toBe(false);
  });
});

describe('Opengrep mapping (recorded output)', () => {
  it('maps results using the rule pack metadata', async () => {
    const catalog = await RuleCatalog.load(RULES);
    const findings = mapOpengrepSarif(recorded('opengrep.sarif.json'), input(), catalog, '2.2.0');
    expect(findings.map((f) => f.category).sort()).toEqual(['security.sqli', 'security.xss']);
    const sqli = findings.find((f) => f.category === 'security.sqli');
    expect(sqli?.remediable).toEqual({ patternId: 'sqli.pg.string-concat' });
    expect(sqli?.severity).toBe('high');
    expect(sqli?.location).toMatchObject({ filePath: 'src/old.js' });
    expect(findings.every((f) => /^[0-9a-f]{64}$/.test(f.id))).toBe(true);
    expect(findings.every((f) => f.deltaStatus === 'new' && f.revision.role === 'head')).toBe(true);
  });

  it('honours the per-category detection switches', async () => {
    const catalog = await RuleCatalog.load(RULES);
    const config = { ...DEFAULT_CONFIG, detection: { ...DEFAULT_CONFIG.detection, xss: false } };
    const findings = mapOpengrepSarif(
      recorded('opengrep.sarif.json'),
      input(config),
      catalog,
      '2.2.0',
    );
    expect(findings.map((f) => f.category)).toEqual(['security.sqli']);
  });

  it('fails on a rule that is not in the catalog (never silently drops findings)', async () => {
    const catalog = await RuleCatalog.load(RULES);
    const sarif = recorded('opengrep.sarif.json').replaceAll('re.xss.dom-sink', 're.unknown.rule');
    expect(() => mapOpengrepSarif(sarif, input(), catalog, '2.2.0')).toThrow(/unknown rule/);
  });

  it('gives repeated identical matches different fingerprints', async () => {
    const catalog = await RuleCatalog.load(RULES);
    const doc = JSON.parse(recorded('opengrep.sarif.json'));
    const dup = structuredClone(doc.runs[0].results[0]);
    dup.locations[0].physicalLocation.region.startLine += 10;
    doc.runs[0].results.push(dup);
    const findings = mapOpengrepSarif(JSON.stringify(doc), input(), catalog, '2.2.0');
    expect(new Set(findings.map((f) => f.id)).size).toBe(findings.length);
  });
});

describe('gitleaks mapping (recorded output)', () => {
  it('never carries a secret value, snippet or author data', () => {
    const [f, ...rest] = mapGitleaksSarif(recorded('gitleaks.sarif.json'), '/work', head, '8.30.1');
    expect(rest).toHaveLength(0);
    expect(f?.category).toBe('security.secret');
    expect(f?.evidence).toEqual({ redacted: true });
    expect(f?.remediable).toBeNull();
    const text = JSON.stringify(f);
    expect(text).not.toContain('REDACTED');
    expect(text).not.toContain('@');
    expect(f?.message).toContain('rotate');
  });
});

describe('OSV-Scanner mapping (recorded output)', () => {
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { lodash: '4.17.20' } },
      'node_modules/lodash': { version: '4.17.20' },
    },
  });
  const delta = new Map([
    ['package-lock.json', computeLockfileDelta('package-lock.json', null, lock)],
  ]);

  it('produces one finding per vulnerable package with deduplicated advisories', () => {
    const findings = mapOsvJson(
      recorded('osv-scanner.json'),
      { workspaceDir: '/work', revision: head },
      delta,
      '2.8.0',
    );
    expect(findings).toHaveLength(1);
    const f = findings[0];
    if (!f) throw new Error('expected a finding');
    expect(f.category).toBe('security.dependency.vulnerable');
    expect(f.location).toMatchObject({
      packageName: 'lodash',
      version: '4.17.20',
      direct: true,
      lockfilePath: 'package-lock.json',
    });
    const advisories = f.evidence.advisories ?? [];
    expect(advisories.length).toBeGreaterThan(1);
    expect(advisories.every((a) => a.id.startsWith('GHSA-'))).toBe(true);
    expect(advisories.some((a) => a.fixedVersions.includes('4.17.21'))).toBe(true);
    expect(['critical', 'high', 'medium', 'low']).toContain(f.severity);
  });

  it('fingerprints are stable across runs', () => {
    const a = mapOsvJson(
      recorded('osv-scanner.json'),
      { workspaceDir: '/work', revision: head },
      delta,
      '2.8.0',
    );
    const b = mapOsvJson(
      recorded('osv-scanner.json'),
      { workspaceDir: '/work', revision: head },
      delta,
      '2.8.0',
    );
    expect(a.map((f) => f.id)).toEqual(b.map((f) => f.id));
  });

  it('fails clearly on invalid JSON', () => {
    expect(() =>
      mapOsvJson('nope', { workspaceDir: '/w', revision: head }, new Map(), '2.8.0'),
    ).toThrow(/invalid JSON/);
  });
});

describe('lockfile delta', () => {
  const lock = (packages: Record<string, unknown>, root: Record<string, unknown>) =>
    JSON.stringify({ lockfileVersion: 3, packages: { '': root, ...packages } });

  const headLock = lock(
    {
      'node_modules/a': { version: '1.0.0', dependencies: { b: '^1.0.0' } },
      'node_modules/b': { version: '1.1.0', dependencies: { c: '^2.0.0' } },
      'node_modules/c': { version: '2.0.0' },
      'node_modules/@s/d': { version: '3.0.0' },
      'node_modules/a/node_modules/c': { version: '1.0.0' },
    },
    { dependencies: { a: '^1.0.0' }, devDependencies: { '@s/d': '^3.0.0' } },
  );
  const baseLock = lock(
    {
      'node_modules/a': { version: '1.0.0', dependencies: { b: '^1.0.0' } },
      'node_modules/b': { version: '1.0.0', dependencies: { c: '^2.0.0' } },
      'node_modules/c': { version: '2.0.0' },
    },
    { dependencies: { a: '^1.0.0' } },
  );

  it('reports packages added or changed, with directness and dependency path', () => {
    const d = computeLockfileDelta('package-lock.json', baseLock, headLock);
    expect([...d.changed.keys()].sort()).toEqual(['@s/d@3.0.0', 'b@1.1.0', 'c@1.0.0']);
    expect(d.changed.get('@s/d@3.0.0')?.direct).toBe(true);
    expect(d.changed.get('b@1.1.0')).toMatchObject({ direct: false, dependencyPath: ['a', 'b'] });
    expect(d.head.get('a@1.0.0')?.direct).toBe(true);
  });

  it('treats everything as changed when the lockfile is new', () => {
    const d = computeLockfileDelta('package-lock.json', null, headLock);
    expect(d.changed.size).toBe(d.head.size);
  });

  it('does not mark a nested copy of a root dependency as direct', () => {
    const l = lock(
      {
        'node_modules/x': { version: '1.0.0', dependencies: { y: '1' } },
        'node_modules/y': { version: '1.0.0' },
        'node_modules/x/node_modules/z': { version: '1.0.0' },
      },
      { dependencies: { x: '1', z: '1' } },
    );
    const p = parseLockfile(l);
    expect(p.rootDependencies.has('z')).toBe(true);
    const d = computeLockfileDelta('package-lock.json', null, l);
    // `z` is declared by the root but only installed nested below x: not a direct install.
    expect(d.head.get('z@1.0.0')?.direct).toBe(false);
  });

  it('reads lockfileVersion 1', () => {
    const v1 = JSON.stringify({
      lockfileVersion: 1,
      dependencies: { a: { version: '1.0.0', requires: { b: '1' } }, b: { version: '1.0.0' } },
    });
    expect(parseLockfile(v1).packages.size).toBe(2);
  });
});
