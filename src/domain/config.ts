import type { AgentRouting } from './agent.ts';
import type { Severity } from './findings.ts';

/** Effective configuration after defaults, ranges and hard limits (docs §22.3, §22.4). */
export interface EffectiveConfig {
  readonly version: 1;
  readonly dependencies: {
    readonly remediate: boolean;
    readonly allowMinor: boolean;
    readonly minReleaseAgeDays: number;
    readonly minSeverity: Exclude<Severity, 'info'>;
    readonly includeDevDependencies: boolean;
    readonly allowedRegistryHosts: readonly string[];
  };
  readonly codeRemediation: {
    readonly sqli: {
      readonly enabled: boolean;
      readonly maxChangedLines: number;
      readonly maxPerPullRequest: number;
    };
  };
  readonly detection: {
    readonly xss: boolean;
    readonly commandInjection: boolean;
    readonly pathTraversal: boolean;
    readonly secrets: boolean;
  };
  readonly paths: { readonly exclude: readonly string[] };
  readonly verification: {
    readonly testCommand?: string;
    readonly buildCommand?: string;
    readonly timeoutMinutes: number;
  };
  readonly agent: {
    readonly provider: 'anthropic';
    readonly model: string;
    readonly effort: 'low' | 'medium' | 'high';
    readonly routing: AgentRouting;
  };
  readonly bots: { readonly dependencyUpdateAuthors: readonly string[] };
  readonly evidence: { readonly artifactRetentionDays: number };
  readonly publish: { readonly identity: 'github-token' | 'github-app' };
  readonly debug: { readonly logPrompts: boolean };
}

export interface ConfigStatus {
  readonly status: 'default' | 'valid' | 'invalid';
  /** Base SHA the configuration was read from. */
  readonly sourceSha: string;
  /** Validation errors when invalid (never contain secret values). */
  readonly errors: readonly string[];
}
