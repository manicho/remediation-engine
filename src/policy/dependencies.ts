import {
  classifyJump,
  compareSeverity,
  compareVersions,
  isCleanRelease,
  specStyle,
} from '../domain/index.ts';
import type {
  AbstainDecision,
  AbstentionCode,
  Decision,
  DependencyFacts,
  DependencyPlan,
  EffectiveConfig,
  Finding,
} from '../domain/index.ts';

const DAY_MS = 86_400_000;

const abstain = (f: Finding, code: AbstentionCode, detail: string): AbstainDecision => ({
  findingId: f.id,
  action: 'abstain',
  code,
  detail,
});

/**
 * Minimum age of a release, in days. The project's own `min-release-age` counts only when it is
 * stricter: its `.npmrc` comes from the pull request, which must not relax the policy (ADR-047).
 */
export function minReleaseAgeDays(config: EffectiveConfig, projectDays = 0): number {
  return Math.max(config.dependencies.minReleaseAgeDays, projectDays);
}

/** Why the policy does not allow the minor step to `version`; `undefined` when it does. */
export function minorStepProblem(
  facts: DependencyFacts,
  config: EffectiveConfig,
  version: string,
): { readonly code: AbstentionCode; readonly detail: string } | undefined {
  const step = `Fixing ${facts.packageName}@${facts.from} needs the minor step to ${version}, which`;
  if (!config.dependencies.allowMinor) {
    return { code: 'ABSTAIN_MINOR_DISABLED', detail: `${step} is disabled in the configuration.` };
  }
  // `verification.testCommand` is about the repository root; other projects have their own script.
  const root = facts.projectDir === '';
  if (facts.hasTestScript === true || (root && config.verification.testCommand !== undefined)) {
    return undefined;
  }
  const why = root
    ? 'the project defines no test command'
    : `the project in ${facts.projectDir} has no test script`;
  return {
    code: 'ABSTAIN_MINOR_REQUIRES_TESTS',
    detail: `${step} requires passing build and tests; ${why}.`,
  };
}

/**
 * Whether a direct dependency may be updated to get rid of a vulnerable one it brings along
 * (ADR-049). `facts` are the ones of the vulnerable package, which is in the same project.
 */
export function allowsParentUpdate(
  facts: DependencyFacts,
  config: EffectiveConfig,
  plan: DependencyPlan,
): boolean {
  if (plan.group === 'devDependencies' && !config.dependencies.includeDevDependencies) return false;
  return plan.jump === 'patch' || minorStepProblem(facts, config, plan.to) === undefined;
}

/**
 * P1 — dependency policy (docs §8.1). Pure: all registry and OSV knowledge arrives in `facts`.
 * Picks the minimal published version that clears every advisory and judges the step to it.
 * A minor step is only attempted when the project has tests that `verify-dynamic` can run; it is
 * published only if its build and tests pass (ADR-017, ADR-050).
 */
export function decideDependency(
  finding: Finding,
  facts: DependencyFacts,
  config: EffectiveConfig,
  nowMs: number,
): Decision {
  const dep = config.dependencies;
  const label = `${facts.packageName}@${facts.from}`;
  if (!dep.remediate) {
    return abstain(
      finding,
      'ABSTAIN_REMEDIATION_DISABLED',
      'Dependency remediation is disabled in the configuration.',
    );
  }
  if (compareSeverity(finding.severity, dep.minSeverity) < 0) {
    return abstain(
      finding,
      'ABSTAIN_BELOW_SEVERITY_THRESHOLD',
      `Severity ${finding.severity} is below the configured threshold (${dep.minSeverity}).`,
    );
  }
  if (facts.lockfileVersion < 2) {
    return abstain(
      finding,
      'ABSTAIN_UNSUPPORTED_LOCKFILE',
      `${facts.lockfilePath} uses lockfileVersion ${facts.lockfileVersion}; only 2 and 3 are supported.`,
    );
  }
  if (facts.workspaces) {
    return abstain(
      finding,
      'ABSTAIN_NPM_WORKSPACES_UNSUPPORTED',
      'The project uses npm workspaces, which are detection-only in this version.',
    );
  }
  if (facts.direct && facts.group === 'devDependencies' && !dep.includeDevDependencies) {
    return abstain(
      finding,
      'ABSTAIN_DEV_DEPENDENCY_EXCLUDED',
      `${label} is a devDependency and devDependencies are excluded by the configuration.`,
    );
  }
  if (facts.lookupError !== undefined) {
    return abstain(
      finding,
      'ABSTAIN_REGISTRY_UNREACHABLE',
      `Could not query the registry or OSV: ${facts.lookupError}`,
    );
  }
  let style: DependencyPlan['style'] = 'in-range';
  if (facts.direct) {
    const parsed = facts.declaredSpec === undefined ? null : specStyle(facts.declaredSpec);
    if (parsed === null) {
      return abstain(
        finding,
        'ABSTAIN_UNSUPPORTED_RANGE',
        `The declared specifier ${facts.declaredSpec === undefined ? '(none)' : `"${facts.declaredSpec}"`} is not a plain version range.`,
      );
    }
    style = parsed;
  }

  const newer = facts.candidates.filter((c) => compareVersions(c.version, facts.from) > 0);
  const clean = newer.filter(isCleanRelease);
  const target = [...clean].sort((a, b) => compareVersions(a.version, b.version))[0];
  if (target === undefined) {
    const anyClean = newer.some((c) => !c.vulnerable);
    return facts.advisoriesWithFix || anyClean
      ? abstain(
          finding,
          'ABSTAIN_NO_ELIGIBLE_VERSION',
          `No release of ${facts.packageName} above ${facts.from} is stable, not deprecated and free of known vulnerabilities.`,
        )
      : abstain(finding, 'ABSTAIN_NO_FIX_AVAILABLE', `No fixed release of ${label} is published.`);
  }

  const jump = classifyJump(facts.from, target.version);
  if (jump === 'major' || jump === 'none') {
    return abstain(
      finding,
      'ABSTAIN_MAJOR_UPGRADE',
      `The minimal fixing version ${target.version} is a major step from ${facts.from} (0.x minor steps count as major).`,
    );
  }
  const minor = jump === 'minor' ? minorStepProblem(facts, config, target.version) : undefined;
  if (minor) return abstain(finding, minor.code, minor.detail);
  const publishedMs =
    target.publishedAt === undefined ? Number.NaN : Date.parse(target.publishedAt);
  if (Number.isNaN(publishedMs)) {
    return abstain(
      finding,
      'ABSTAIN_REGISTRY_UNREACHABLE',
      `The registry did not report when ${facts.packageName}@${target.version} was published.`,
    );
  }
  const minAgeDays = minReleaseAgeDays(config, facts.projectMinReleaseAgeDays);
  if (nowMs - publishedMs < minAgeDays * DAY_MS) {
    const source =
      minAgeDays > dep.minReleaseAgeDays ? " (min-release-age in the project's .npmrc)" : '';
    return abstain(
      finding,
      'ABSTAIN_RELEASE_TOO_RECENT',
      `${facts.packageName}@${target.version} was published ${target.publishedAt}, less than ${minAgeDays} day(s) ago${source}.`,
    );
  }

  return {
    findingId: finding.id,
    action: 'remediate',
    remediatorId: 'npm-dependency',
    plan: {
      kind: 'dependency',
      packageName: facts.packageName,
      lockfilePath: facts.lockfilePath,
      projectDir: facts.projectDir,
      from: facts.from,
      to: target.version,
      jump,
      direct: facts.direct,
      ...(facts.group ? { group: facts.group } : {}),
      style,
      advisories: [...facts.advisoryIds],
      publishedAt: target.publishedAt as string,
    },
  };
}
