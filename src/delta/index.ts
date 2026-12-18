/**
 * Pairs base and head findings by stable fingerprint to classify new, preexisting and resolved.
 *
 * Public API of the `delta` module. Other modules must import from this file only.
 */
import { isDependencyLocation } from '../domain/index.ts';
import type { Category, Finding, PreexistingSummary } from '../domain/index.ts';

export const MODULE_NAME = 'delta' as const;

export interface DeltaResult {
  /** Introduced by the pull request (`deltaStatus: "new"`). */
  readonly new: Finding[];
  /** Present before the pull request (`deltaStatus: "preexisting"`). */
  readonly preexisting: Finding[];
  /** Present in the merge-base and gone in the head. */
  readonly resolved: Finding[];
}

export interface DeltaOptions {
  /**
   * Dependency findings only count as new when their `lockfile|name@version` was added or changed
   * by the pull request (docs §16.4, step 4). Absent → fingerprints alone decide.
   */
  readonly changedPackages?: ReadonlySet<string>;
}

export function packageKey(lockfilePath: string, name: string, version: string): string {
  return `${lockfilePath}|${name}@${version}`;
}

/** Classifies head findings against the merge-base findings by fingerprint (docs §13.8). */
export function computeDelta(
  baseFindings: readonly Finding[],
  headFindings: readonly Finding[],
  options: DeltaOptions = {},
): DeltaResult {
  const baseIds = new Set(baseFindings.map((f) => f.id));
  const headIds = new Set(headFindings.map((f) => f.id));
  const added: Finding[] = [];
  const preexisting: Finding[] = [];

  for (const f of headFindings) {
    let isNew = !baseIds.has(f.id);
    if (isNew && options.changedPackages && isDependencyLocation(f.location)) {
      const { lockfilePath, packageName, version } = f.location;
      isNew = options.changedPackages.has(packageKey(lockfilePath, packageName, version));
    }
    if (isNew) added.push({ ...f, deltaStatus: 'new' });
    else preexisting.push({ ...f, deltaStatus: 'preexisting' });
  }
  const resolved = baseFindings.filter((f) => !headIds.has(f.id));
  return { new: added, preexisting, resolved };
}

export function summarizePreexisting(preexisting: readonly Finding[]): PreexistingSummary {
  const byCategory: Partial<Record<Category, number>> = {};
  for (const f of preexisting) byCategory[f.category] = (byCategory[f.category] ?? 0) + 1;
  return { count: preexisting.length, byCategory };
}
