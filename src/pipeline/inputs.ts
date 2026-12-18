import type { AnalysisArtifact } from '../audit/index.ts';
import type { EffectiveConfig } from '../domain/index.ts';
import { EngineError, sha256Hex, stableStringify } from '../shared/index.ts';

/**
 * SHA-256 an earlier trusted job published as a job output. Code of the pull request (in
 * `verify-dynamic`) can replace artifacts of the run but not those outputs (ADR-017). `undefined`
 * outside the workflow; an empty value never matches.
 */
export function expectedDigest(
  env: NodeJS.ProcessEnv,
  artifact: 'analysis' | 'candidates',
): string | undefined {
  return env[artifact === 'analysis' ? 'RE_ANALYSIS_SHA256' : 'RE_CANDIDATES_SHA256'];
}

/** The configuration travels in the analysis artifact; it must still match the recorded hash. */
export function configOf(analysis: AnalysisArtifact): EffectiveConfig {
  const config = analysis.effectiveConfig;
  if (!config || `sha256:${sha256Hex(stableStringify(config))}` !== analysis.config.effectiveHash) {
    throw new EngineError(
      'ARTIFACT_SCHEMA_INVALID',
      'The configuration in the analysis does not match its recorded hash.',
    );
  }
  return config;
}
