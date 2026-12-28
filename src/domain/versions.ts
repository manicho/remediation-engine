import type { CandidateVersion } from './remediation.ts';

/** Pure semantic-version helpers used by the dependency policy (docs §8.1). */

export interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(version: string): ParsedVersion | null {
  const m = VERSION_RE.exec(version.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] === undefined ? [] : m[4].split('.'),
  };
}

export function isPrerelease(version: string): boolean {
  const p = parseVersion(version);
  return p === null || p.prerelease.length > 0;
}

/** Whether a published version may be proposed: stable, not deprecated, no known vulnerability. */
export function isCleanRelease(c: CandidateVersion): boolean {
  return !isPrerelease(c.version) && !c.deprecated && !c.vulnerable;
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  // A release outranks any of its prereleases.
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
    } else if (xn !== yn) {
      return xn ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** Semver precedence. Throws on unparsable input: callers filter with `parseVersion` first. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`Not a semantic version: ${x ? b : a}`);
  return (
    Math.sign(x.major - y.major) ||
    Math.sign(x.minor - y.minor) ||
    Math.sign(x.patch - y.patch) ||
    comparePrerelease(x.prerelease, y.prerelease)
  );
}

export type VersionJump = 'none' | 'patch' | 'minor' | 'major';

/**
 * Size of the step from `from` to `to`. In 0.x a minor step is breaking by convention, so it is
 * classified as major (docs §8.1, "Paquetes 0.x").
 */
export function classifyJump(from: string, to: string): VersionJump {
  const a = parseVersion(from);
  const b = parseVersion(to);
  if (!a || !b) return 'major';
  if (b.major !== a.major) return 'major';
  if (b.minor !== a.minor) return a.major === 0 ? 'major' : 'minor';
  return b.patch !== a.patch ? 'patch' : 'none';
}

/** How a `package.json` specifier is rewritten when the dependency is bumped. */
export type SpecStyle = 'caret' | 'tilde' | 'exact' | 'in-range';

const EXACT_RE = /^(\d+\.\d+\.\d+)$/;
const PREFIXED_RE = /^([\^~])(\d+\.\d+\.\d+)$/;
/** Plain version ranges (`>=1 <2`, `1.x`, `*`, `||`); anything else is a tag, URL or alias. */
const RANGE_RE = /^[\dxX*<>=^~.|\s-]*$/;

/**
 * Preserves the declared style (docs §26.3 M2). `in-range` leaves `package.json` untouched and
 * moves only the lockfile; `null` means the specifier is not a plain version range.
 */
export function specStyle(spec: string): SpecStyle | null {
  const s = spec.trim();
  if (EXACT_RE.test(s)) return 'exact';
  const m = PREFIXED_RE.exec(s);
  if (m) return m[1] === '^' ? 'caret' : 'tilde';
  return s !== '' && RANGE_RE.test(s) ? 'in-range' : null;
}
