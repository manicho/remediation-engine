import type { DependencyGroup } from '../domain/index.ts';

interface LockPackage {
  readonly version?: string;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

/** A direct dependency that brings a package along, however far down. */
export interface Dependent {
  readonly packageName: string;
  readonly from: string;
  readonly group: DependencyGroup;
  readonly spec: string;
}

const GROUPS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
const PREFIX = 'node_modules/';
const nameOf = (path: string): string => path.slice(path.lastIndexOf(PREFIX) + PREFIX.length);

/** Where Node.js finds `name` from the package at `path`: the closest `node_modules` upwards. */
function resolve(packages: Record<string, LockPackage>, path: string, name: string) {
  for (let at = path; ;) {
    const found = `${at === '' ? '' : `${at}/`}${PREFIX}${name}`;
    if (packages[found]) return found;
    if (at === '') return undefined;
    const up = at.lastIndexOf(`/${PREFIX}`);
    at = up < 0 ? '' : at.slice(0, up);
  }
}

/**
 * The direct dependencies of a lockfile that bring any of the `versions` of `name` along, closest
 * first. Peer dependencies do not count: updating a package does not move what it only asks for.
 */
export function directDependents(
  lockText: string,
  name: string,
  versions: ReadonlySet<string>,
): Dependent[] {
  const { packages = {} } = JSON.parse(lockText) as { packages?: Record<string, LockPackage> };
  const usedBy = new Map<string, string[]>();
  for (const [path, entry] of Object.entries(packages)) {
    if (path === '') continue;
    for (const dep of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies })) {
      const at = resolve(packages, path, dep);
      if (at !== undefined) usedBy.set(at, [...(usedBy.get(at) ?? []), path]);
    }
  }
  // Breadth first, so that a Set keeps the closest ones first.
  const seen = new Set(
    Object.keys(packages).filter(
      (path) => nameOf(path) === name && versions.has(packages[path]?.version ?? ''),
    ),
  );
  for (const path of seen) for (const user of usedBy.get(path) ?? []) seen.add(user);

  const root = packages[''] ?? {};
  return [...seen].flatMap((path): Dependent[] => {
    const packageName = nameOf(path);
    const group = GROUPS.find((g) => root[g]?.[packageName] !== undefined);
    const from = packages[path]?.version;
    if (path !== `${PREFIX}${packageName}` || packageName === name || !group || !from) return [];
    return [{ packageName, from, group, spec: root[group]?.[packageName] ?? '' }];
  });
}
