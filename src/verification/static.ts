import { join } from 'node:path';
import type { OsvScannerAnalyzer } from '../analyzers/index.ts';
import { isDependencyLocation } from '../domain/index.ts';
import type {
  DependencyRemediation,
  DiscardCode,
  EffectiveConfig,
  Finding,
  VerificationResult,
} from '../domain/index.ts';
import type { ToolRunner, Workspace } from '../execution/index.ts';
import { toErrorMessage } from '../shared/index.ts';
import { checkScope, hashResults, lockProblems, parseDiffFiles, result } from './checks.ts';

export interface StaticVerificationInput {
  readonly head: Workspace;
  readonly headSha: string;
  readonly scratchDir: string;
  readonly config: EffectiveConfig;
  readonly runner: ToolRunner;
  readonly osv: OsvScannerAnalyzer;
  /** Findings of the analysis, to look up the ones each remediation must resolve. */
  readonly findings: readonly Finding[];
  readonly remediations: readonly DependencyRemediation[];
}

/** `lockfile|name@version|advisory` tuples: what a scan says about a lockfile. */
function tuples(findings: readonly Finding[]): Set<string> {
  const out = new Set<string>();
  for (const f of findings) {
    if (!isDependencyLocation(f.location)) continue;
    for (const a of f.evidence.advisories ?? []) {
      out.add(`${f.location.lockfilePath}|${f.location.packageName}@${f.location.version}|${a.id}`);
    }
  }
  return out;
}

/** How many versions of a package each `lockfile|name|advisory` affects. */
function affectedVersions(found: ReadonlySet<string>): (tuple: string) => number {
  const key = (tuple: string): string => tuple.replace(/@[^@|]*(\|[^|]*)$/, '$1');
  const counts = new Map<string, number>();
  for (const t of found) counts.set(key(t), (counts.get(key(t)) ?? 0) + 1);
  return (tuple) => counts.get(key(tuple)) ?? 0;
}

/**
 * Compares two scans by the versions each advisory affects, not by the exact version: an update may
 * move a copy it is not about to another version with the same advisory (ADR-048).
 */
function compareScans(head: ReadonlySet<string>, after: ReadonlySet<string>) {
  const before = affectedVersions(head);
  const now = affectedVersions(after);
  return {
    /** Advisories that reach more versions of a package than before. */
    added: [...after].filter((t) => !head.has(t) && now(t) > before(t)),
    /** Whether the version is gone and was not replaced by another one with the same advisory. */
    gone: (t: string): boolean => !after.has(t) && (now(t) === 0 || now(t) < before(t)),
  };
}

export interface StaticRound {
  readonly remediations: DependencyRemediation[];
  readonly failed: boolean;
}

const lockfilesOf = (rs: readonly DependencyRemediation[]): string[] => [
  ...new Set(rs.map((r) => r.plan.lockfilePath)),
];

/**
 * Static verification V1, V2, V5, V6 and V7 of a chain of dependency patches (docs §7.3, §9.2).
 * Every patch is checked on the state the previous verified patches leave, so the chain that is
 * published is exactly the chain that was verified. Patches that fail are discarded and the caller
 * rebuilds the survivors, since later diffs were produced on top of the failed one.
 *
 * When every patch passes, each one also gets the findings that disappeared with it although it was
 * not made for them: updating a package moves the ones it brings along (ADR-046).
 */
export async function verifyStaticRound(input: StaticVerificationInput): Promise<StaticRound> {
  const { head, runner } = input;
  const lockfiles = lockfilesOf(input.remediations);
  const scratch = await head.addWorktree(input.scratchDir, input.headSha);
  const out: DependencyRemediation[] = [];
  let failed = false;
  /** Finding → first remediation of the chain without it. */
  const claimed = new Map<string, string>();
  try {
    const baselineScan = await input.osv.analyze(
      {
        workspaceDir: head.dir,
        revision: { sha: input.headSha, role: 'head' },
        config: input.config,
      },
      lockfiles,
      new Map(),
    );
    const baseProblems = new Map<string, Set<string>>();
    for (const r of input.remediations) {
      const dir = r.plan.projectDir;
      if (baseProblems.has(dir)) continue;
      const p = await lockProblems(runner, join(head.dir, dir));
      baseProblems.set(dir, p.ok ? p.problems : new Set(['__unavailable__']));
    }
    const headTuples = tuples(baselineScan.findings);
    const intended = new Set(input.remediations.flatMap((r) => r.findingIds));
    const others = input.findings.filter((f) => !intended.has(f.id));

    for (const r of input.remediations) {
      const checks: VerificationResult[] = [];
      const t0 = Date.now();
      const scope = checkScope(r, input.config.dependencies.allowedRegistryHosts, t0);
      let applyError: string | null = null;
      let patched = false;
      if (scope.status === 'Passed') {
        applyError = await scratch.applyPatch(r.patch.unifiedDiff, true);
        if (applyError === null) {
          applyError = await scratch.applyPatch(r.patch.unifiedDiff);
          patched = applyError === null;
        }
      }
      checks.push(
        applyError === null && scope.status === 'Passed'
          ? result(
              'V1',
              r.id,
              'Passed',
              'OK',
              `The patch applies cleanly on ${input.headSha.slice(0, 7)}.`,
              t0,
            )
          : scope.status !== 'Passed'
            ? result(
                'V1',
                r.id,
                'Not Run',
                'OUT_OF_SCOPE_CHANGE',
                'Not applied: the scope check failed.',
                t0,
              )
            : result('V1', r.id, 'Failed', 'PATCH_DOES_NOT_APPLY', `git apply: ${applyError}`, t0),
        scope,
      );

      let results: Record<string, string> | undefined;
      let alsoFixed: string[] = [];
      if (patched) {
        const t5 = Date.now();
        results = await hashResults(
          scratch.dir,
          parseDiffFiles(r.patch.unifiedDiff).map((f) => f.path),
        );
        const dir = join(scratch.dir, r.plan.projectDir);
        const after = await lockProblems(runner, dir);
        const base = baseProblems.get(r.plan.projectDir) ?? new Set<string>();
        if (!after.ok) {
          checks.push(result('V5', r.id, 'Failed', 'LOCKFILE_UNRESOLVABLE', after.detail, t5));
        } else {
          const added = [...after.problems].filter((p) => !base.has(p));
          checks.push(
            added.length === 0
              ? result(
                  'V5',
                  r.id,
                  'Passed',
                  'OK',
                  'The patched lockfile resolves without running scripts and adds no problems.',
                  t5,
                )
              : result(
                  'V5',
                  r.id,
                  'Failed',
                  'LOCKFILE_UNRESOLVABLE',
                  `npm ls reports new problems: ${added.slice(0, 3).join('; ')}`,
                  t5,
                ),
          );
        }

        const t6 = Date.now();
        const scan = await input.osv.analyze(
          {
            workspaceDir: scratch.dir,
            revision: { sha: input.headSha, role: 'patched' },
            config: input.config,
          },
          lockfiles,
          new Map(),
        );
        if (scan.status !== 'completed') {
          const why = `OSV-Scanner did not complete: ${scan.note ?? scan.status}`;
          checks.push(result('V6', r.id, 'Not Run', 'ANALYZER_FAILED', why, t6));
          checks.push(result('V7', r.id, 'Not Run', 'ANALYZER_FAILED', why, t6));
        } else {
          const originals = input.findings.filter((f) => r.findingIds.includes(f.id));
          const wanted = tuples(originals);
          const after6 = tuples(scan.findings);
          const { added, gone } = compareScans(headTuples, after6);
          const still = [...wanted].filter((tup) => !gone(tup));
          checks.push(
            still.length === 0
              ? result(
                  'V6',
                  r.id,
                  'Passed',
                  'OK',
                  `${r.plan.updatedFor ?? `${r.plan.packageName}@${r.plan.from}`} no longer carries the original advisories.`,
                  t6,
                )
              : result(
                  'V6',
                  r.id,
                  'Failed',
                  'FINDING_STILL_PRESENT',
                  `Still present: ${still.slice(0, 3).join('; ')}`,
                  t6,
                ),
          );
          alsoFixed = others
            .filter((f) => {
              const own = [...tuples([f])];
              return own.length > 0 && own.every((tup) => headTuples.has(tup) && gone(tup));
            })
            .map((f) => f.id)
            .filter((id) => !claimed.has(id));
          const t7 = Date.now();
          checks.push(
            added.length === 0
              ? result(
                  'V7',
                  r.id,
                  'Passed',
                  'OK',
                  'No vulnerability appears that the head did not already have. Code analyzers are unaffected: the patch only touches dependency manifests.',
                  t7,
                )
              : result(
                  'V7',
                  r.id,
                  'Failed',
                  'NEW_FINDING',
                  `New: ${added.slice(0, 3).join('; ')}`,
                  t7,
                ),
          );
        }
      } else {
        for (const id of ['V5', 'V6', 'V7'] as const) {
          checks.push(
            result(id, r.id, 'Not Run', 'PATCH_DOES_NOT_APPLY', 'The patch was not applied.', t0),
          );
        }
      }

      const verdict = judge(checks);
      if (verdict.discard) {
        failed = true;
        if (patched) await scratch.reset();
        out.push({ ...r, verification: checks, status: 'discarded', discardCode: verdict.discard });
      } else {
        // The next patch is verified on top of this one.
        await scratch.commitAll(`verified ${r.id}`);
        for (const id of alsoFixed) claimed.set(id, r.id);
        out.push({
          ...r,
          verification: checks,
          status: 'verified',
          patch: { ...r.patch, ...(results ? { results } : {}) },
        });
      }
    }
  } catch (e) {
    throw new Error(`Static verification failed: ${toErrorMessage(e)}`, { cause: e });
  } finally {
    await head.removeWorktree(input.scratchDir).catch(() => undefined);
  }
  // A chain with a failure is rebuilt, and what disappeared may then depend on something else.
  if (failed) return { remediations: out, failed };
  return {
    remediations: out.map((r) => ({
      ...r,
      findingIds: [
        ...r.findingIds,
        ...[...claimed].filter(([, owner]) => owner === r.id).map(([id]) => id),
      ].sort(),
    })),
    failed,
  };
}

/** P3 (docs §8.3): a mandatory check that did not pass discards that remediation only. */
export function judge(checks: readonly VerificationResult[]): { discard?: DiscardCode } {
  const mandatory = checks.filter((c) => c.mandatory);
  if (mandatory.some((c) => c.checkId === 'V7' && c.reasonCode === 'NEW_FINDING')) {
    return { discard: 'DISCARD_NEW_FINDING_INTRODUCED' };
  }
  if (mandatory.some((c) => c.status === 'Failed'))
    return { discard: 'DISCARD_VERIFICATION_FAILED' };
  if (mandatory.some((c) => c.status === 'Not Run'))
    return { discard: 'DISCARD_VERIFICATION_NOT_RUN' };
  return {};
}
