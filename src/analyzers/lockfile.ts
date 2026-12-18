import type { AnalyzerId } from '../domain/index.ts';

export interface LockedPackage {
  readonly key: string;
  readonly name: string;
  readonly version: string;
  readonly resolved?: string;
  readonly dependencies: readonly string[];
}

export interface ParsedLockfile {
  readonly lockfileVersion: number;
  readonly packages: ReadonlyMap<string, LockedPackage>;
  /** Names declared by the root project (dependencies, devDependencies, optionalDependencies). */
  readonly rootDependencies: ReadonlySet<string>;
}

interface RawEntry {
  version?: string;
  resolved?: string;
  link?: boolean;
  dependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
  peerDependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}

function nameFromKey(key: string): string {
  const idx = key.lastIndexOf('node_modules/');
  return idx === -1 ? key : key.slice(idx + 'node_modules/'.length);
}

/** Parses package-lock.json (lockfileVersion 2 and 3 via `packages`; 1 via `dependencies`). */
export function parseLockfile(content: string): ParsedLockfile {
  const doc = JSON.parse(content) as {
    lockfileVersion?: number;
    packages?: Record<string, RawEntry>;
    dependencies?: Record<
      string,
      {
        version?: string;
        resolved?: string;
        requires?: Record<string, string>;
        dependencies?: Record<string, unknown>;
      }
    >;
  };
  const lockfileVersion = doc.lockfileVersion ?? 1;
  const packages = new Map<string, LockedPackage>();
  const root = new Set<string>();

  if (doc.packages) {
    for (const [key, raw] of Object.entries(doc.packages)) {
      if (key === '') {
        for (const group of [raw.dependencies, raw.devDependencies, raw.optionalDependencies]) {
          for (const n of Object.keys(group ?? {})) root.add(n);
        }
        continue;
      }
      if (raw.link || typeof raw.version !== 'string' || !key.includes('node_modules/')) continue;
      packages.set(key, {
        key,
        name: nameFromKey(key),
        version: raw.version,
        ...(raw.resolved !== undefined ? { resolved: raw.resolved } : {}),
        dependencies: [
          ...Object.keys(raw.dependencies ?? {}),
          ...Object.keys(raw.optionalDependencies ?? {}),
        ],
      });
    }
  } else if (doc.dependencies) {
    // lockfileVersion 1: nested tree; the top level is what the project installs directly.
    const walk = (deps: NonNullable<typeof doc.dependencies>, prefix: string): void => {
      for (const [name, d] of Object.entries(deps)) {
        const key = `${prefix}node_modules/${name}`;
        if (typeof d.version === 'string') {
          packages.set(key, {
            key,
            name,
            version: d.version,
            ...(d.resolved !== undefined ? { resolved: d.resolved } : {}),
            dependencies: Object.keys(d.requires ?? {}),
          });
        }
        if (d.dependencies) walk(d.dependencies as NonNullable<typeof doc.dependencies>, `${key}/`);
      }
    };
    walk(doc.dependencies, '');
  }
  return { lockfileVersion, packages, rootDependencies: root };
}

export interface ChangedPackage {
  readonly name: string;
  readonly version: string;
  readonly direct: boolean;
  /** Dependency chain from a root dependency to the package (names only). */
  readonly dependencyPath: readonly string[];
}

export interface LockfileDelta {
  readonly lockfilePath: string;
  readonly lockfileVersion: number;
  /** `name@version` → info, for packages added or whose resolved version changed. */
  readonly changed: ReadonlyMap<string, ChangedPackage>;
  /** Directness and path for every installed `name@version` of the head lockfile. */
  readonly head: ReadonlyMap<string, ChangedPackage>;
}

function resolveDependency(
  lock: ParsedLockfile,
  fromKey: string,
  depName: string,
): LockedPackage | undefined {
  let scope = fromKey;
  for (;;) {
    const found = lock.packages.get(`${scope}${scope === '' ? '' : '/'}node_modules/${depName}`);
    if (found) return found;
    if (scope === '') return undefined;
    const idx = scope.lastIndexOf('/node_modules/');
    scope = idx === -1 ? '' : scope.slice(0, idx);
  }
}

/** Breadth-first search from the root dependencies: shortest chain to every installed package. */
function dependencyPaths(lock: ParsedLockfile): Map<string, string[]> {
  const paths = new Map<string, string[]>();
  const queue: LockedPackage[] = [];
  for (const name of lock.rootDependencies) {
    const pkg = resolveDependency(lock, '', name);
    if (pkg && !paths.has(pkg.key)) {
      paths.set(pkg.key, [pkg.name]);
      queue.push(pkg);
    }
  }
  while (queue.length > 0) {
    const current = queue.shift() as LockedPackage;
    const here = paths.get(current.key) as string[];
    for (const depName of current.dependencies) {
      const child = resolveDependency(lock, current.key, depName);
      if (child && !paths.has(child.key)) {
        paths.set(child.key, [...here, child.name]);
        queue.push(child);
      }
    }
  }
  return paths;
}

/** `LockfileDeltaAnalyzer` core (docs §16.4): what the pull request added or changed, and why. */
export function computeLockfileDelta(
  lockfilePath: string,
  baseContent: string | null,
  headContent: string,
): LockfileDelta {
  const head = parseLockfile(headContent);
  const base = baseContent === null ? undefined : parseLockfile(baseContent);
  const baseVersions = new Set<string>();
  for (const p of base?.packages.values() ?? []) baseVersions.add(`${p.name}@${p.version}`);

  const paths = dependencyPaths(head);
  const all = new Map<string, ChangedPackage>();
  const changed = new Map<string, ChangedPackage>();
  for (const pkg of head.packages.values()) {
    const id = `${pkg.name}@${pkg.version}`;
    const path = paths.get(pkg.key) ?? [pkg.name];
    const direct = pkg.key === `node_modules/${pkg.name}` && head.rootDependencies.has(pkg.name);
    const info: ChangedPackage = {
      name: pkg.name,
      version: pkg.version,
      direct,
      dependencyPath: path,
    };
    const previous = all.get(id);
    // A package installed twice is direct if any copy is.
    if (!previous || (!previous.direct && direct)) all.set(id, info);
    if (!baseVersions.has(id)) changed.set(id, all.get(id) as ChangedPackage);
  }
  return { lockfilePath, lockfileVersion: head.lockfileVersion, changed, head: all };
}

export const LOCKFILE_DELTA_ANALYZER_ID: AnalyzerId = 'lockfile-delta';
