import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, loadConfig } from '../../src/config/index.ts';

const SHA = 'a'.repeat(40);

describe('loadConfig', () => {
  it('uses safe defaults when the file is absent', () => {
    const r = loadConfig(null, SHA);
    expect(r.status.status).toBe('default');
    expect(r.config).toEqual(DEFAULT_CONFIG);
    expect(r.effectiveHash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('merges user values over defaults section by section', () => {
    const r = loadConfig('version: 1\ndependencies:\n  minReleaseAgeDays: 7\n', SHA);
    expect(r.status.status).toBe('valid');
    expect(r.config.dependencies.minReleaseAgeDays).toBe(7);
    expect(r.config.dependencies.allowMinor).toBe(true);
    expect(r.config.agent.model).toBe('claude-opus-5-6');
  });

  it('is deterministic: the same input has the same hash', () => {
    const a = loadConfig('version: 1\ndetection:\n  xss: false\n', SHA);
    const b = loadConfig('detection:\n  xss: false\nversion: 1\n', SHA);
    expect(a.effectiveHash).toBe(b.effectiveHash);
    expect(a.effectiveHash).not.toBe(loadConfig(null, SHA).effectiveHash);
  });

  it.each([
    ['syntax error', 'version: 1\n  bad: [\n'],
    ['not a mapping', '- a\n- b\n'],
    ['wrong version', 'version: 2\n'],
    ['unknown key', 'version: 1\nunknown: true\n'],
    ['out of range', 'version: 1\ncodeRemediation:\n  sqli:\n    maxChangedLines: 31\n'],
    [
      'hard limit on agent cap',
      'version: 1\ncodeRemediation:\n  sqli:\n    maxPerPullRequest: 6\n',
    ],
    ['verification timeout above hard max', 'version: 1\nverification:\n  timeoutMinutes: 31\n'],
    ['wrong type', 'version: 1\ndependencies:\n  allowMinor: "yes please"\n'],
  ])('fails closed on %s', (_name, yaml) => {
    const r = loadConfig(yaml, SHA);
    expect(r.status.status).toBe('invalid');
    expect(r.status.errors.length).toBeGreaterThan(0);
    // fail-closed: effective config is the defaults, never a partially applied file
    expect(r.config).toEqual(DEFAULT_CONFIG);
  });

  it('rejects oversized files and YAML alias bombs', () => {
    expect(loadConfig(`version: 1\n# ${'x'.repeat(70_000)}\n`, SHA).status.status).toBe('invalid');
    const bomb = [
      'a: &a [x,x,x,x,x,x,x,x,x,x]',
      ...'bcdefghijklmnop'
        .split('')
        .map(
          (c, i) => `${c}: &${c} [${'*' + 'abcdefghijklmnop'[i]},${'*' + 'abcdefghijklmnop'[i]}]`,
        ),
    ].join('\n');
    expect(loadConfig(`version: 1\n${bomb}\n`, SHA).status.status).toBe('invalid');
  });

  it('limits artifact retention to 90 days in public repositories', () => {
    const yaml = 'version: 1\nevidence:\n  artifactRetentionDays: 120\n';
    expect(loadConfig(yaml, SHA, { repositoryIsPrivate: true }).status.status).toBe('valid');
    expect(loadConfig(yaml, SHA, { repositoryIsPrivate: false }).status.status).toBe('invalid');
  });
});
