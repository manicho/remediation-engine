import { access, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isParentUpdate, isRealTestScript, projectDirOf, projectsOf } from '../domain/index.ts';
import type {
  DynamicCheck,
  DynamicCheckId,
  EffectiveConfig,
  ProjectChecks,
  Remediation,
  VerificationReasonCode,
  VerificationStatus,
} from '../domain/index.ts';
import type { ToolResult, ToolRunner, Workspace } from '../execution/index.ts';
import { EngineError, namesNoFiles } from '../shared/index.ts';
import { hashResults } from './checks.ts';
import { blocksFixes } from './rules.ts';

/**
 * Dynamic verification V8–V10 (docs §7.3, ADR-017, ADR-050). This is the only code of the engine that
 * executes code of the pull request; it runs in a job without secrets or write permissions, and
 * reports nothing but statuses, reason codes and durations.
 */

type Outcome =
  | { readonly kind: 'passed'; readonly note?: VerificationReasonCode }
  | { readonly kind: 'failed' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'absent'; readonly status: VerificationStatus; readonly reason: Reason }
  | { readonly kind: 'blocked'; readonly reason: 'INSTALL_FAILED' | 'TIMEOUT' };

type Reason = VerificationReasonCode;
type Step = 'install' | 'build' | 'typecheck' | 'test';

interface Commands {
  readonly build?: string;
  /** The project's own script. Without it, a plain `tsc --noEmit` is tried (ADR-047). */
  readonly typecheck?: string;
  /** The `tsconfig.json` of the project names no files, so `tsc --noEmit` would check nothing. */
  readonly nothingToTypecheck: boolean;
  readonly test?: string;
}

interface Pass {
  install: Outcome;
  build: Outcome;
  typecheck: Outcome;
  test: Outcome;
  ms: Record<Step, number>;
}

export interface DynamicVerificationInput {
  /** Clean checkout of the analyzed head. */
  readonly head: Workspace;
  readonly headSha: string;
  /** Directory the scratch worktrees are created under. */
  readonly scratchDir: string;
  readonly config: EffectiveConfig;
  readonly runner: ToolRunner;
  /** Verified remediations, in chain order. */
  readonly remediations: readonly Remediation[];
  /** Receives the output tail of commands that did not succeed. */
  readonly log: (line: string) => void;
  readonly now?: () => number;
}

/** What `checkTogether` needs about the project whose fixes it checks. */
interface ProjectInput extends DynamicVerificationInput {
  /** Relative to the root of the repository ('' = root). */
  readonly projectDir: string;
  /** `undefined` when the directory holds no `package-lock.json`. */
  readonly commands: Commands | undefined;
}

const CHECKS: readonly DynamicCheckId[] = ['V8', 'V9', 'V10'];
const TAIL_LINES = 40;
/**
 * A command cut off with the fixes only counts as slower than the original when the original
 * finished within this share of the time it was given. The baseline has more time left and a warm
 * npm cache, so a slow suite can finish there and not with the fixes.
 */
const CLEARLY_FASTER = 0.8;

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const notRun = (reasonCode: Reason): DynamicCheck[] =>
  CHECKS.map((checkId) => ({ checkId, status: 'Not Run', reasonCode, durationMs: 0 }));

/** Output of the pull request's code must never be read by the runner as a workflow command. */
export function quoteUntrusted(text: string): string[] {
  return text
    .split(/[\r\n]+/)
    .filter((l) => l.trim() !== '')
    .slice(-TAIL_LINES)
    .map((l) => `| ${l.slice(0, 500).replace(/##\[/g, '## [')}`);
}

/**
 * Version of the Node.js that runs the project's commands: the first `node` on the PATH, which the
 * workflow chose from `.nvmrc`, `.node-version` or `engines.node` (plan B6). Read before any code
 * of the pull request runs. `undefined` when it cannot be read.
 */
export async function projectNodeVersion(
  runner: ToolRunner,
  dir: string,
): Promise<string | undefined> {
  const res = await runner.run({
    command: 'node',
    args: ['--version'],
    cwd: dir,
    timeoutMs: 30_000,
  });
  return res.exitCode === 0 ? /^v(\d{1,4}\.\d{1,4}\.\d{1,4})\s*$/.exec(res.stdout)?.[1] : undefined;
}

/** Name of a project for the log. A directory of the pull request must not act as a command. */
export const projectLabel = (dir: string): string =>
  dir === '' ? 'repository root' : quoteUntrusted(dir).join(' ').slice(2);

/**
 * Checks every project that has fixes, each one with its own fixes and no others, so that a failure
 * is only about them (ADR-050). The results come in the order of `projectsOf`.
 *
 * Each project may use an equal share of the time that is left, so what one does not need goes to
 * the ones after it. The repository root, usually the largest, goes last.
 */
export async function verifyDynamic(input: DynamicVerificationInput): Promise<ProjectChecks[]> {
  const now = input.now ?? Date.now;
  const deadline = now() + input.config.verification.timeoutMinutes * 60_000;
  const projects = projectsOf(input.remediations);
  // What to run is decided before any code of the pull request has executed, in any project.
  const commands = new Map<string, Commands | undefined>();
  for (const dir of projects) {
    commands.set(dir, await readCommands(join(input.head.dir, dir), dir, input.config));
  }
  const results = new Map<string, ProjectChecks>();
  const order = [...projects.filter((dir) => dir !== ''), ...projects.filter((dir) => dir === '')];
  for (const [i, projectDir] of order.entries()) {
    const share = now() + (deadline - now()) / (order.length - i);
    const scratchDir = join(input.scratchDir, String(i));
    input.log(`Project: ${projectLabel(projectDir)}`);
    results.set(
      projectDir,
      await verifyProject(
        {
          ...input,
          scratchDir,
          projectDir,
          commands: commands.get(projectDir),
          remediations: input.remediations.filter((r) => projectDirOf(r.plan) === projectDir),
        },
        share,
      ),
    );
    // Several copies of `node_modules` per project could fill the disk of the runner.
    if (i < order.length - 1) {
      await rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  return projects.flatMap((dir) => results.get(dir) ?? []);
}

/**
 * Checks all the fixes of a project together. When they break something, those that update a direct
 * dependency for another package are the ones that change the most: the rest is checked without
 * them, so that they do not take the others with them (ADR-049).
 */
async function verifyProject(input: ProjectInput, deadline: number): Promise<ProjectChecks> {
  const checks = await checkTogether(input, deadline);
  const broken = checks.filter(blocksFixes).map((c) => c.checkId);
  const others = input.remediations.filter((r) => !isParentUpdate(r));
  if (broken.length === 0 || others.length === 0 || others.length === input.remediations.length) {
    return { checks };
  }
  input.log('Checking again without the updates made for another package.');
  const scratchDir = join(input.scratchDir, 'without-parents');
  const again = await checkTogether({ ...input, scratchDir, remediations: others }, deadline);
  const cleared = again.every(
    (c) => !blocksFixes(c) && (!broken.includes(c.checkId) || c.status === 'Passed'),
  );
  return cleared ? { checks: again, withoutParentUpdates: true } : { checks };
}

async function checkTogether(input: ProjectInput, deadline: number): Promise<DynamicCheck[]> {
  const { commands } = input;
  if (!commands) return notRun('NO_NPM_PROJECT');
  const start = (input.now ?? Date.now)();
  const half = start + (deadline - start) / 2;

  const patched = await input.head.addWorktree(join(input.scratchDir, 'patched'), input.headSha);
  const baseline = await input.head.addWorktree(join(input.scratchDir, 'baseline'), input.headSha);
  await applyVerified(patched, input.remediations);

  // Half of the time left for the patched code; the baseline, only needed on failure, gets the rest.
  const first = await runPass(input, patched, commands, half, 'patched', {
    typecheck: true,
    test: true,
  });
  const broken = (o: Outcome): boolean => o.kind === 'failed' || o.kind === 'timeout';
  const needed = [first.install, first.build, first.typecheck, first.test].some(broken);
  const second = needed
    ? await runPass(input, baseline, commands, deadline, 'baseline', {
        typecheck: broken(first.typecheck),
        test: broken(first.test),
      })
    : undefined;

  const installBroke = broken(first.install);
  const clearlyFaster = (step: Step): boolean =>
    second !== undefined && second.ms[step] < first.ms[step] * CLEARLY_FASTER;
  const checks = [
    judgeCheck(
      'V8',
      installBroke ? first.install : first.build,
      installBroke ? second?.install : second?.build,
      first.ms.install + first.ms.build,
      clearlyFaster(installBroke ? 'install' : 'build'),
    ),
    judgeCheck(
      'V9',
      first.typecheck,
      second?.typecheck,
      first.ms.typecheck,
      clearlyFaster('typecheck'),
    ),
    judgeCheck('V10', first.test, second?.test, first.ms.test, clearlyFaster('test')),
  ];

  // Before a fix is blamed, what failed is repeated once from a clean checkout: a build or a test
  // that depends on the network fails now and then on any code (ADR-048).
  const outcomes = {
    V8: installBroke ? first.install : first.build,
    V9: first.typecheck,
    V10: first.test,
  };
  const doubtful = (id: DynamicCheckId): boolean =>
    outcomes[id].kind === 'failed' &&
    checks.some((c) => c.checkId === id && c.reasonCode === 'REGRESSION');
  if (!CHECKS.some(doubtful)) return checks;
  const retry = await input.head.addWorktree(join(input.scratchDir, 'retry'), input.headSha);
  await applyVerified(retry, input.remediations);
  const again = await runPass(input, retry, commands, deadline, 'retry', {
    typecheck: installBroke || doubtful('V9'),
    test: installBroke || doubtful('V10'),
  });
  return checks.map((c) => {
    const [outcome, ms] =
      c.checkId === 'V8'
        ? [again.build, again.ms.install + again.ms.build]
        : c.checkId === 'V9'
          ? [again.typecheck, again.ms.typecheck]
          : [again.test, again.ms.test];
    if (doubtful(c.checkId)) {
      return outcome.kind === 'passed'
        ? { ...c, status: 'Passed', reasonCode: 'PASSED_ON_RETRY', durationMs: ms }
        : c;
    }
    // Not tried the first time because the install failed. A failure now has nothing to be
    // compared with, so the check stays as not run.
    const untried = installBroke && c.checkId !== 'V8';
    return untried && (outcome.kind === 'passed' || outcome.kind === 'absent')
      ? judgeCheck(c.checkId, outcome, undefined, ms, false)
      : c;
  });
}

/** Rule R (docs §7.3): a failure only counts as a regression when the baseline did not fail too. */
function judgeCheck(
  checkId: DynamicCheckId,
  patched: Outcome,
  baseline: Outcome | undefined,
  durationMs: number,
  baselineClearlyFaster: boolean,
): DynamicCheck {
  const as = (status: VerificationStatus, reasonCode: Reason): DynamicCheck => ({
    checkId,
    status,
    reasonCode,
    durationMs,
  });
  switch (patched.kind) {
    case 'passed':
      return as('Passed', patched.note ?? 'OK');
    case 'absent':
      return as(patched.status, patched.reason);
    case 'blocked':
      return as('Not Run', patched.reason);
    default: {
      if (baseline?.kind === 'failed') return as('Failed', 'BASELINE_ALREADY_FAILING');
      if (baseline?.kind === 'blocked' && baseline.reason === 'INSTALL_FAILED') {
        return as('Failed', 'BASELINE_ALREADY_FAILING');
      }
      if (patched.kind === 'timeout' && baseline?.kind === 'passed' && !baselineClearlyFaster) {
        return as('Not Run', 'TIMEOUT');
      }
      if (baseline?.kind === 'passed' || baseline?.kind === 'absent')
        return as('Failed', 'REGRESSION');
      // The baseline did not finish. A command that exited with an error cannot be excused; one
      // that only ran out of time (slow suite on both sides) was simply not verified.
      return patched.kind === 'failed' ? as('Failed', 'TIMEOUT') : as('Not Run', 'TIMEOUT');
    }
  }
}

/**
 * The configured commands are written for the repository root and only apply there. Any other
 * project runs its own scripts (ADR-050).
 */
async function readCommands(
  dir: string,
  projectDir: string,
  config: EffectiveConfig,
): Promise<Commands | undefined> {
  if (!(await exists(join(dir, 'package-lock.json')))) return undefined;
  const configured: Partial<EffectiveConfig['verification']> =
    projectDir === '' ? config.verification : {};
  let scripts: { build?: unknown; typecheck?: unknown; test?: unknown } = {};
  try {
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
      scripts?: typeof scripts;
    };
    scripts = manifest.scripts ?? {};
  } catch {
    // Without a readable manifest there is nothing to run beyond the install.
  }
  const build =
    configured.buildCommand ?? (typeof scripts.build === 'string' ? 'npm run build' : undefined);
  const typecheck =
    typeof scripts.typecheck === 'string' && scripts.typecheck.trim() !== ''
      ? 'npm run typecheck'
      : undefined;
  const test = configured.testCommand ?? (isRealTestScript(scripts.test) ? 'npm test' : undefined);
  const tsconfig = await readFile(join(dir, 'tsconfig.json'), 'utf8').catch(() => '');
  return {
    nothingToTypecheck: namesNoFiles(tsconfig),
    ...(build ? { build } : {}),
    ...(typecheck ? { typecheck } : {}),
    ...(test ? { test } : {}),
  };
}

/** Applies the verified chain and checks that the files are byte for byte the verified ones. */
async function applyVerified(ws: Workspace, remediations: readonly Remediation[]): Promise<void> {
  const expected: Record<string, string> = {};
  for (const r of remediations) {
    const error = await ws.applyPatch(r.patch.unifiedDiff);
    if (error !== null) {
      throw new EngineError('ARTIFACT_SCHEMA_INVALID', `The verified patch ${r.id}: ${error}`);
    }
    Object.assign(expected, r.patch.results ?? {});
  }
  const actual = await hashResults(ws.dir, Object.keys(expected));
  if (Object.entries(expected).some(([path, sha]) => actual[path] !== sha)) {
    throw new EngineError(
      'ARTIFACT_SCHEMA_INVALID',
      'The patched files differ from the verified ones.',
    );
  }
}

async function runPass(
  input: ProjectInput,
  checkout: Workspace,
  commands: Commands,
  deadline: number,
  label: 'patched' | 'baseline' | 'retry',
  wanted: { typecheck: boolean; test: boolean },
): Promise<Pass> {
  const now = input.now ?? Date.now;
  const dir = join(checkout.dir, input.projectDir);
  const ms: Record<Step, number> = { install: 0, build: 0, typecheck: 0, test: 0 };

  const exec = async (step: Step, command: string, args: string[]): Promise<Outcome> => {
    const left = deadline - now();
    if (left <= 0) return { kind: 'timeout' };
    const res: ToolResult = await input.runner.run({
      command,
      args,
      cwd: dir,
      timeoutMs: left,
      env: { CI: 'true' },
      killTree: true,
      keepTail: true,
      maxOutputBytes: 256 * 1024,
    });
    ms[step] = res.durationMs;
    const ok = res.exitCode === 0 && !res.timedOut;
    input.log(
      `${label} ${step}: ${ok ? 'passed' : res.timedOut ? 'timed out' : `exit ${String(res.exitCode)}`} (${(res.durationMs / 1000).toFixed(1)} s)`,
    );
    if (ok) return { kind: 'passed' };
    for (const line of quoteUntrusted(`${res.stdout}\n${res.stderr}`)) input.log(line);
    return res.timedOut ? { kind: 'timeout' } : { kind: 'failed' };
  };

  const install = await exec('install', 'npm', [
    'ci',
    '--no-audit',
    '--no-fund',
    // The project has its own lockfile, even if the root also lists it as one of its workspaces.
    ...(input.projectDir === '' ? [] : ['--workspaces=false']),
  ]);
  if (install.kind !== 'passed') {
    const blocked: Outcome = {
      kind: 'blocked',
      reason: install.kind === 'timeout' ? 'TIMEOUT' : 'INSTALL_FAILED',
    };
    return { install, build: blocked, typecheck: blocked, test: blocked, ms };
  }
  const build: Outcome =
    commands.build === undefined
      ? { kind: 'passed', note: 'NO_BUILD_SCRIPT' }
      : await exec('build', 'sh', ['-c', commands.build]);

  const tsc = join(dir, 'node_modules', '.bin', 'tsc');
  let typecheck: Outcome = { kind: 'absent', status: 'Not Applicable', reason: 'NO_TSCONFIG' };
  if (wanted.typecheck && commands.typecheck !== undefined) {
    typecheck = await exec('typecheck', 'sh', ['-c', commands.typecheck]);
  } else if (
    wanted.typecheck &&
    !commands.nothingToTypecheck &&
    (await exists(join(dir, 'tsconfig.json'))) &&
    (await exists(tsc))
  ) {
    typecheck = await exec('typecheck', tsc, ['--noEmit']);
  }
  let test: Outcome = { kind: 'absent', status: 'Not Run', reason: 'NO_TEST_SCRIPT' };
  if (wanted.test && commands.test !== undefined) {
    test = await exec('test', 'sh', ['-c', commands.test]);
  }
  return { install, build, typecheck, test, ms };
}
