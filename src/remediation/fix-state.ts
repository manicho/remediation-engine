import { posix } from 'node:path';
import type { FixVerdict } from '../domain/index.ts';
import { parseSource, queryCalls, replacedCall, syntaxError } from '../shared/index.ts';

/** What a published fix changed, as its commit message says it. */
export type FixTarget =
  | { readonly kind: 'sqli'; readonly path: string }
  | {
      readonly kind: 'dependency';
      readonly path: string;
      readonly packageName: string;
      readonly from: string;
      readonly to: string;
    };

/** Reads the subjects `sqliCommitMessage` and `commitMessage` write. */
export function fixTarget(message: string): FixTarget | undefined {
  const subject = message.split('\n', 1)[0] ?? '';
  const sqli = /^fix\(security\): parameterize SQL query in (.+)$/.exec(subject);
  if (sqli) return { kind: 'sqli', path: sqli[1] as string };
  const dep = /^fix\(deps\): bump (\S+) (\S+) -> (\S+)(?: in (.+))? \([^()]*\)$/.exec(subject);
  if (!dep) return undefined;
  return {
    kind: 'dependency',
    path: posix.join(dep[4] ?? '', 'package-lock.json'),
    packageName: dep[1] as string,
    from: dep[2] as string,
    to: dep[3] as string,
  };
}

/** Something a fix may remove or put, and where it is. */
interface Item {
  readonly id: string;
  readonly scope: string;
}

/** Every installed copy of a package. `null` when the lockfile cannot be read. */
function installedCopies(lockText: string, name: string): Item[] | null {
  try {
    const { packages } = JSON.parse(lockText) as {
      packages: Record<string, { version?: string } & Record<string, object | undefined>>;
    };
    const root = packages[''];
    const declared = ['dependencies', 'devDependencies', 'optionalDependencies'].some(
      (group) => root?.[group] && Object.hasOwn(root[group], name),
    );
    return Object.entries(packages)
      .filter(([key, p]) => `/${key}`.endsWith(`/node_modules/${name}`) && p.version)
      .map(([key, p]) => ({ id: p.version as string, scope: `${key} ${declared}` }));
  } catch {
    return null;
  }
}

const callsIn = (path: string, text: string): Item[] | null =>
  syntaxError(path, text) === null ? queryCalls(parseSource(path, text)) : null;

const undetermined = (
  reason: Extract<FixVerdict, { state: 'undetermined' }>['reason'],
): FixVerdict => ({ state: 'undetermined', reason });

/**
 * Whether the fix that turned `before` into `after` is in place in `current`, another version of
 * the same file (ADR-043). Only texts are compared, so how it got there does not matter.
 */
export function judgeFix(
  target: FixTarget,
  before: string,
  after: string,
  current: string,
): FixVerdict {
  let removed: string;
  let put: string;
  let read: (text: string) => Item[] | null;
  if (target.kind === 'dependency') {
    ({ from: removed, to: put } = target);
    read = (text) => installedCopies(text, target.packageName);
  } else {
    const call = replacedCall(parseSource(target.path, before), parseSource(target.path, after));
    if (!call) return undetermined('fix-not-recognized');
    removed = call.removed.id;
    put = call.put.id;
    read = (text) => callsIn(target.path, text);
  }
  const [was, fixed, now] = [read(before), read(after), read(current)];
  if (!was || !fixed) return undetermined('fix-not-recognized');
  if (!now) return undetermined('file-not-readable');

  const count = (items: readonly Item[], id: string, scopes?: ReadonlySet<string>): number =>
    items.filter((i) => i.id === id && (!scopes || scopes.has(i.scope))).length;
  // Where the fix acted. The same code elsewhere proves nothing about it.
  const places = new Set(
    was
      .map((i) => i.scope)
      .filter((s) => count(was, removed, new Set([s])) > count(fixed, removed, new Set([s]))),
  );
  if (places.size === 0) return undetermined('fix-not-recognized');

  if (
    count(now, put) >= count(fixed, put) &&
    count(now, removed) <= count(fixed, removed) &&
    // npm can move the copies of a package around: the totals fit, but the old one is back.
    count(now, removed, places) <= count(fixed, removed, places)
  ) {
    return { state: 'kept' };
  }
  if (
    count(now, removed, places) >= count(was, removed, places) &&
    count(now, put) <= count(was, put)
  ) {
    return { state: 'reverted' };
  }
  return undetermined('changed');
}
