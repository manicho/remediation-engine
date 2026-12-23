import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { OpengrepAnalyzer } from '../../src/analyzers/index.ts';
import { loadConfig } from '../../src/config/index.ts';
import {
  ProcessToolRunner,
  ToolInstaller,
  currentPlatform,
  parseToolsLock,
} from '../../src/execution/index.ts';
import type { ExtendedCase } from '../quality/case-format.ts';
import { sourceOf } from '../quality/sqli-cases.ts';
import { EXTENDED_PUBLIC_CASES, loadCases } from '../quality/sqli-extended.ts';

/**
 * Every case of the enlarged quality set is one the engine would really send to a model: the real
 * Opengrep, with the origin analysis of ADR-023, reports its call (ADR-034).
 */
const ENGINE = join(import.meta.dirname, '../..');
const TOOLS_DIR =
  process.env['RE_TOOLS_DIR'] ?? join(homedir(), '.cache', 'remediation-engine', 'tools');
const reservedPath = process.env['RESERVED_CASES'];
const CASES: readonly ExtendedCase[] = [
  ...EXTENDED_PUBLIC_CASES,
  ...(reservedPath ? loadCases(reservedPath) : []),
];

let opengrep: OpengrepAnalyzer;
beforeAll(async () => {
  const runner = new ProcessToolRunner();
  const installer = new ToolInstaller({
    lock: parseToolsLock(readFileSync(join(ENGINE, 'tools/tools.lock.json'), 'utf8')),
    cacheDir: TOOLS_DIR,
    platform: currentPlatform(),
    runner,
  });
  const bin = await installer.install('opengrep');
  opengrep = new OpengrepAnalyzer({
    binaryPath: bin.path,
    toolVersion: bin.version,
    rulesDir: join(ENGINE, 'rules/javascript-typescript'),
    runner,
  });
}, 300_000);

describe('enlarged quality set detection', () => {
  it('reports the flagged call of every case', async () => {
    const dir = mkdtempSync(join(tmpdir(), 're-quality-'));
    const files = CASES.map((c, i) => {
      const name = `c${i}.${c.file.endsWith('.ts') ? 'ts' : 'js'}`;
      const source = sourceOf(c);
      writeFileSync(join(dir, name), source);
      return { c, name, line: source.slice(0, source.indexOf(c.call)).split('\n').length };
    });
    const res = await opengrep.analyze({
      workspaceDir: dir,
      revision: { sha: '0'.repeat(40), role: 'head' },
      config: loadConfig(null, '0'.repeat(40)).config,
      targets: files.map((f) => f.name),
    });
    expect(res.status).toBe('completed');
    const findings = res.status === 'completed' ? res.findings : [];
    const missed = files
      .filter(
        ({ name, line }) =>
          !findings.some(
            (f) =>
              f.category === 'security.sqli' &&
              'filePath' in f.location &&
              f.location.filePath === name &&
              f.location.startLine === line,
          ),
      )
      .map(({ c }) => (reservedPath ? 'a case' : c.id));
    expect(missed).toEqual([]);
  }, 300_000);
});
