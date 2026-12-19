import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  DependencyRemediation,
  VerificationId,
  VerificationReasonCode,
  VerificationResult,
  VerificationStatus,
} from '../domain/index.ts';
import type { ToolRunner } from '../execution/index.ts';
import { sha256Hex } from '../shared/index.ts';

export function result(
  checkId: VerificationId,
  remediationId: string,
  status: VerificationStatus,
  reasonCode: VerificationReasonCode,
  summary: string,
  startedAt: number,
  mandatory = true,
): VerificationResult {
  return {
    checkId,
    remediationId,
    status,
    reasonCode,
    mandatory,
    evidence: { summary, durationMs: Math.max(0, Date.now() - startedAt) },
    executedIn: 'trusted-static',
  };
}

interface DiffFile {
  readonly path: string;
  readonly lines: readonly string[];
  readonly structural: boolean;
}

/** Splits a git unified diff into per-file sections and flags non-content changes. */
export function parseDiffFiles(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: { path: string; lines: string[]; structural: boolean } | undefined;
  for (const line of diff.split('\n')) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header) {
      current = { path: header[2] as string, lines: [], structural: header[1] !== header[2] };
      files.push(current);
      continue;
    }
    if (!current) continue;
    if (
      /^(new|deleted) file mode |^(old|new) mode |^(rename|copy) (from|to) |^Binary files |^GIT binary patch/.test(
        line,
      )
    ) {
      current.structural = true;
    }
    current.lines.push(line);
  }
  return files;
}

const manifestLine = (name: string): RegExp =>
  new RegExp(`^"${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"\\s*:\\s*"[^"]*",?$`);

/**
 * V2 — scope of a dependency patch (docs §7.3): only the manifest line of the dependency (direct
 * bumps with a rewritten specifier) and the lockfile may change, and every `resolved` URL a patch
 * adds must point at an allowed registry host.
 */
export function checkScope(
  remediation: DependencyRemediation,
  allowedHosts: readonly string[],
  startedAt = Date.now(),
): VerificationResult {
  const plan = remediation.plan;
  const prefix = plan.projectDir === '' ? '' : `${plan.projectDir}/`;
  const lockPath = `${prefix}package-lock.json`;
  const manifestPath = `${prefix}package.json`;
  const allowManifest = plan.direct && plan.style !== 'in-range';
  const fail = (reason: VerificationReasonCode, why: string): VerificationResult =>
    result('V2', remediation.id, 'Failed', reason, why, startedAt);

  const files = parseDiffFiles(remediation.patch.unifiedDiff);
  if (files.length === 0) return fail('OUT_OF_SCOPE_CHANGE', 'The patch changes no file.');
  for (const f of files) {
    if (f.structural)
      return fail('OUT_OF_SCOPE_CHANGE', `${f.path}: renames, modes and binaries are not allowed.`);
    if (f.path === manifestPath && allowManifest) {
      const changed = f.lines.filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l));
      const ok = changed.every((l) => manifestLine(plan.packageName).test(l.slice(1).trim()));
      if (!ok)
        return fail(
          'OUT_OF_SCOPE_CHANGE',
          `${f.path} changes more than the ${plan.packageName} specifier.`,
        );
    } else if (f.path !== lockPath) {
      return fail(
        'OUT_OF_SCOPE_CHANGE',
        `${f.path} is outside the allowed scope (${allowManifest ? `${manifestPath}, ` : ''}${lockPath}).`,
      );
    }
  }
  if (!files.some((f) => f.path === lockPath)) {
    return fail('OUT_OF_SCOPE_CHANGE', `The patch does not touch ${lockPath}.`);
  }
  for (const f of files.filter((x) => x.path === lockPath)) {
    for (const line of f.lines) {
      const m = /^\+\s*"resolved"\s*:\s*"([^"]*)"/.exec(line);
      if (!m) continue;
      const host = httpsHost(m[1] as string);
      if (host === '' || !allowedHosts.includes(host)) {
        return fail(
          'DISALLOWED_REGISTRY_HOST',
          `The patch resolves a package from "${(m[1] as string).slice(0, 80)}", which is not an allowed registry host.`,
        );
      }
    }
  }
  return result(
    'V2',
    remediation.id,
    'Passed',
    'OK',
    `Only ${[...files.map((f) => f.path)].join(', ')} change; resolved hosts are allowed.`,
    startedAt,
  );
}

/** Hashes the files a patch changed, as they are on disk after applying it. */
export async function hashResults(
  dir: string,
  paths: readonly string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const p of paths) out[p] = sha256Hex(await readFile(join(dir, p)));
  return out;
}

/** Problems `npm ls` reports for a lockfile (invalid, missing, extraneous), without local paths. */
export async function lockProblems(
  runner: ToolRunner,
  projectDir: string,
): Promise<{ ok: true; problems: Set<string> } | { ok: false; detail: string }> {
  const res = await runner.run({
    command: 'npm',
    args: [
      'ls',
      '--package-lock-only',
      '--all',
      '--json',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
    ],
    cwd: projectDir,
    timeoutMs: 120_000,
    maxOutputBytes: 64 * 1024 * 1024,
  });
  if (res.timedOut || res.truncated)
    return { ok: false, detail: 'npm ls timed out or produced too much output' };
  try {
    const doc = JSON.parse(res.stdout) as { problems?: string[] };
    const strip = (p: string): string =>
      p.replace(/\s+\/\S+$/, '').replace(/\s+[A-Za-z]:\\\S+$/, '');
    return { ok: true, problems: new Set((doc.problems ?? []).map(strip)) };
  } catch {
    return { ok: false, detail: `npm ls exited with ${String(res.exitCode)} and no JSON report` };
  }
}

function httpsHost(resolved: string): string {
  try {
    const url = new URL(resolved);
    return url.protocol === 'https:' ? url.host : '';
  } catch {
    return '';
  }
}
