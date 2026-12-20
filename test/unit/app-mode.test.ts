import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ARTIFACT_FILES, buildManifest, writeArtifact } from '../../src/audit/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import type { Remediation } from '../../src/domain/index.ts';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { createLogger, sha256Hex } from '../../src/shared/index.ts';
import { FAKE_TOKEN, SHA_A, SHA_B, analysis } from '../helpers/records.ts';

/** `publish` with `publish.identity: github-app` (ADR-025). */
const BEFORE = '{"dep":"^1.0.0"}\n';
const AFTER = '{"dep":"^1.0.1"}\n';
const DIFF = `diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-${BEFORE}+${AFTER}`;
const APP_TOKEN = ['app', 'tok', '456'].join('-');

const FIX: Remediation = {
  id: 'dep',
  findingIds: ['e'.repeat(64)],
  remediatorId: 'npm-dependency',
  plan: {
    kind: 'dependency',
    packageName: 'dep',
    lockfilePath: 'package-lock.json',
    projectDir: '',
    from: '1.0.0',
    to: '1.0.1',
    jump: 'patch',
    direct: true,
    style: 'caret',
    advisories: [],
    publishedAt: '2026-01-01T00:00:00Z',
  },
  patch: {
    unifiedDiff: DIFF,
    sha256: sha256Hex(DIFF),
    changedFiles: ['package.json'],
    changedLines: 2,
    results: { 'package.json': sha256Hex(AFTER) },
  },
  commitMessage: 'fix(deps): bump dep from 1.0.0 to 1.0.1',
  verification: [
    {
      checkId: 'V1',
      remediationId: 'dep',
      status: 'Passed',
      reasonCode: 'OK',
      mandatory: true,
      evidence: { summary: '', durationMs: 0 },
      executedIn: 'trusted-static',
    },
  ],
  status: 'verified',
};

async function publish(appToken: string | undefined, remediations: Remediation[]) {
  const dir = mkdtempSync(join(tmpdir(), 're-app-'));
  await writeArtifact(
    dir,
    ARTIFACT_FILES.analysis,
    'analysis',
    analysis({
      hasCandidates: remediations.length > 0,
      effectiveConfig: { ...DEFAULT_CONFIG, publish: { identity: 'github-app' } },
    }),
  );
  if (remediations.length > 0) {
    await writeArtifact(dir, ARTIFACT_FILES.candidates, 'candidates', {
      schemaVersion: '1.0.0',
      headSha: SHA_A,
      remediations,
      combinedVerification: [],
      manifest: buildManifest(remediations),
    });
  }
  const summary = join(dir, 'summary.md');
  writeFileSync(summary, '');
  const writes: { path: string; token: string; body: string }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    const token = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? '';
    if ((init?.method ?? 'GET') !== 'GET') {
      writes.push({ path: pathname, token, body: String(init?.body) });
      return Response.json({ id: 3, sha: SHA_B, number: 9, html_url: 'u', base: { ref: 'f' } });
    }
    if (pathname.includes('/git/ref/')) return new Response('{}', { status: 404 });
    if (pathname.endsWith('/pulls/7')) {
      return Response.json({
        state: 'open',
        head: { sha: SHA_A, ref: 'feature' },
        base: { ref: 'main' },
      });
    }
    if (pathname.includes('/git/commits/')) {
      return Response.json({ sha: SHA_A, message: 'x', tree: { sha: SHA_B }, parents: [] });
    }
    if (pathname.includes('/contents/')) return Response.json({ sha: SHA_B });
    if (pathname.includes('/git/blobs/')) {
      return Response.json({ content: Buffer.from(BEFORE).toString('base64'), encoding: 'base64' });
    }
    return Response.json([]);
  }) as unknown as typeof fetch;
  const code = await main(
    {
      INPUT_MODE: 'publish',
      'INPUT_ARTIFACT-DIR': dir,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_RUN_ID: '42',
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_TOKEN: FAKE_TOKEN,
      ...(appToken === undefined ? {} : { RE_APP_TOKEN: appToken }),
    },
    { log: createLogger(() => undefined), runner: new ProcessToolRunner(), fetchImpl },
  );
  const text = readFileSync(join(dir, 'remediation-run.json'), 'utf8');
  return { code, writes, text, remediation: JSON.parse(text).publication.remediation };
}

const COMMENT = '/repos/o/r/issues/7/comments';

describe('App mode', () => {
  it('opens the pull request with the token of the App and comments with the other one', async () => {
    const r = await publish(APP_TOKEN, [FIX]);
    expect(r.code).toBe(0);
    expect(r.remediation).toMatchObject({ status: 'created', pullRequest: 9 });
    expect(r.writes.filter((w) => w.token === FAKE_TOKEN).map((w) => w.path)).toEqual([COMMENT]);
    expect(r.writes.filter((w) => w.token === APP_TOKEN).map((w) => w.path)).toContain(
      '/repos/o/r/pulls',
    );
    expect(r.text).not.toContain(APP_TOKEN);
  });

  it.each([undefined, ''])('publishes nothing without a token of the App (%j)', async (token) => {
    const r = await publish(token, [FIX]);
    expect(r.code).toBe(0);
    expect(r.remediation).toMatchObject({ status: 'blocked', code: 'PUBLISH_APP_UNAVAILABLE' });
    expect(r.writes.map((w) => w.path)).toEqual([COMMENT]);
    expect(r.writes[0]?.body).toContain('PUBLISH_APP_UNAVAILABLE');
  });

  it('needs no App when there is nothing to publish', async () => {
    const r = await publish(undefined, []);
    expect(r.remediation).toEqual({ status: 'none' });
  });
});
