import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ARTIFACT_FILES, writeArtifact } from '../../src/audit/index.ts';
import type { DynamicCheck, Remediation } from '../../src/domain/index.ts';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { createLogger } from '../../src/shared/index.ts';
import {
  applyDynamicRules,
  projectNodeVersion,
  quoteUntrusted,
} from '../../src/verification/index.ts';
import { analysis } from '../helpers/records.ts';

const remediation = (name: string, jump: 'patch' | 'minor', projectDir = ''): Remediation => ({
  id: name,
  findingIds: [name],
  remediatorId: 'npm-dependency',
  plan: {
    kind: 'dependency',
    packageName: name,
    lockfilePath: 'package-lock.json',
    projectDir,
    from: '1.0.0',
    to: '1.0.1',
    jump,
    direct: true,
    style: 'caret',
    advisories: [],
    publishedAt: '2026-01-01T00:00:00Z',
  },
  patch: { unifiedDiff: '', sha256: 'a'.repeat(64), changedFiles: [], changedLines: 0 },
  commitMessage: 'fix(deps): x',
  verification: [
    {
      checkId: 'V1',
      remediationId: name,
      status: 'Passed',
      reasonCode: 'OK',
      mandatory: true,
      evidence: { summary: '', durationMs: 0 },
      executedIn: 'trusted-static',
    },
  ],
  status: 'verified',
});

const checks = (
  v8: [DynamicCheck['status'], DynamicCheck['reasonCode']],
  v10: [DynamicCheck['status'], DynamicCheck['reasonCode']],
): DynamicCheck[] => [
  { checkId: 'V8', status: v8[0], reasonCode: v8[1], durationMs: 1 },
  { checkId: 'V9', status: 'Not Applicable', reasonCode: 'NO_TSCONFIG', durationMs: 0 },
  { checkId: 'V10', status: v10[0], reasonCode: v10[1], durationMs: 1 },
];

const verdicts = (rs: readonly Remediation[]) => rs.map((r) => r.discardCode ?? r.status);
const set = [remediation('a', 'patch'), remediation('b', 'minor')];

describe('Rule R', () => {
  it('keeps everything when build and tests pass, recording V8 and V10 on the minor step', () => {
    const out = applyDynamicRules(set, checks(['Passed', 'OK'], ['Passed', 'OK']));
    expect(verdicts(out.remediations)).toEqual(['verified', 'verified']);
    expect(out.remediations[1]?.verification.map((v) => v.checkId)).toEqual(['V1', 'V8', 'V10']);
  });

  it.each(['REGRESSION', 'TIMEOUT'] as const)('discards all on a blocking %s', (reason) => {
    const out = applyDynamicRules(set, checks(['Passed', 'OK'], ['Failed', reason]));
    expect(verdicts(out.remediations)).toEqual([
      'DISCARD_COMBINED_REGRESSION',
      'DISCARD_COMBINED_REGRESSION',
    ]);
  });

  it('a failing baseline drops only the minor step and withdraws what passed on the whole set', () => {
    const out = applyDynamicRules(
      set,
      checks(['Passed', 'OK'], ['Failed', 'BASELINE_ALREADY_FAILING']),
    );
    expect(verdicts(out.remediations)).toEqual(['verified', 'DISCARD_VERIFICATION_FAILED']);
    expect(out.combinedVerification.map((v) => `${v.checkId} ${v.reasonCode}`)).toEqual([
      'V8 VERIFIED_ON_DIFFERENT_SET',
      'V9 NO_TSCONFIG',
      'V10 BASELINE_ALREADY_FAILING',
    ]);
  });

  it('missing results keep patch steps and drop minor ones', () => {
    const out = applyDynamicRules(set);
    expect(verdicts(out.remediations)).toEqual(['verified', 'DISCARD_VERIFICATION_NOT_RUN']);
    expect(out.combinedVerification.every((v) => v.status === 'Not Run')).toBe(true);
  });

  it('never keeps a fix that was built on top of a dropped one', () => {
    const out = applyDynamicRules([remediation('b', 'minor'), remediation('a', 'patch')]);
    expect(verdicts(out.remediations)).toEqual([
      'DISCARD_VERIFICATION_NOT_RUN',
      'DISCARD_VERIFICATION_NOT_RUN',
    ]);
  });
});

describe('untrusted output', () => {
  it('cannot issue workflow commands', () => {
    for (const line of quoteUntrusted('::add-mask::x\r  ::error::y\n##[group]z')) {
      expect(line.startsWith('| ')).toBe(true);
      expect(line).not.toContain('##[');
    }
  });

  it('a command that leaves a child holding the pipes is still cut off', async () => {
    const res = await new ProcessToolRunner().run({
      command: 'sh',
      args: ['-c', 'echo start; sleep 60 & sleep 60'],
      timeoutMs: 500,
      killTree: true,
    });
    expect(res.timedOut).toBe(true);
    expect(res.durationMs).toBeLessThan(20_000);
  }, 30_000);

  it('keeps the end of long output when asked', async () => {
    const res = await new ProcessToolRunner().run({
      command: 'sh',
      args: ['-c', 'i=0; while [ $i -lt 200 ]; do echo line-$i; i=$((i+1)); done'],
      timeoutMs: 10_000,
      keepTail: true,
      maxOutputBytes: 64,
    });
    expect(res.truncated).toBe(true);
    expect(res.stdout.trimEnd().endsWith('line-199')).toBe(true);
    expect(Buffer.byteLength(res.stdout)).toBeLessThanOrEqual(64);
  });
});

describe('Node.js of the project (plan B6)', () => {
  it('reads the version of the node on the PATH', async () => {
    const version = await projectNodeVersion(new ProcessToolRunner(), tmpdir());
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('ignores anything that is not a plain version', async () => {
    const answering = (stdout: string, exitCode = 0) => ({
      run: async () => ({
        exitCode,
        stdout,
        stderr: '',
        timedOut: false,
        truncated: false,
        durationMs: 1,
      }),
    });
    expect(await projectNodeVersion(answering('v22.11.0\n'), '/')).toBe('22.11.0');
    expect(await projectNodeVersion(answering('v22.11.0 ::warning::x'), '/')).toBeUndefined();
    expect(await projectNodeVersion(answering('', 127), '/')).toBeUndefined();
  });
});

describe('publish rejects artifacts replaced after the trusted job wrote them', () => {
  it('fails closed when the analysis does not match the digest of the job output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 're-pin-'));
    await writeArtifact(dir, ARTIFACT_FILES.analysis, 'analysis', analysis());
    const summary = join(dir, 'summary.md');
    writeFileSync(summary, '');
    const lines: string[] = [];
    for (const digest of ['0'.repeat(64), '']) {
      const code = await main(
        {
          INPUT_MODE: 'publish',
          'INPUT_ARTIFACT-DIR': dir,
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_STEP_SUMMARY: summary,
          RE_ANALYSIS_SHA256: digest,
        },
        { log: createLogger((l) => lines.push(l)) },
      );
      expect(code).toBe(1);
    }
    expect(lines.join('\n')).toContain('ARTIFACT_SCHEMA_INVALID');
  });
});
