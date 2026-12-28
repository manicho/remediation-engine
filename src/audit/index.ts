/**
 * Builds and validates the run record and writes evidence artifacts.
 *
 * Public API of the `audit` module. Other modules must import from this file only.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  DynamicCheck,
  EffectiveConfig,
  ProposalOutcome,
  ProviderUsage,
  PublicationRecord,
  Remediation,
  RunError,
  RunRecord,
  SqliContext,
  VerificationResult,
} from '../domain/index.ts';
import { EngineError, assertSchema, maskText, sha256Hex } from '../shared/index.ts';
import type { SchemaId } from '../shared/index.ts';

export const MODULE_NAME = 'audit' as const;

/** Artifacts of one run must stay small (docs §25.4, guardrail 6). */
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;

export const ARTIFACT_FILES = {
  analysis: 'analysis.json',
  candidates: 'candidates.json',
  proposals: 'proposals.json',
  'dynamic-results': 'dynamic-results.json',
  'remediation-run': 'remediation-run.json',
  'remediation-outcome': 'remediation-outcome.json',
  'remediation-fix-states': 'remediation-fix-states.json',
} as const;

/** The analysis artifact is a partial run record: it lacks only what `publish` adds. */
export type AnalysisArtifact = Omit<
  RunRecord,
  'remediations' | 'combinedVerification' | 'publication' | 'cost'
> & {
  readonly hasCandidates?: boolean;
  readonly hasSqliCandidates?: boolean;
  /** Patches built by `analyze`, to be verified by `verify-static`. */
  readonly candidates?: readonly Remediation[];
  /** Configuration the run applies; later jobs re-check it against `config.effectiveHash`. */
  readonly effectiveConfig?: EffectiveConfig;
  /** SQL injection findings prepared for the `propose` job. */
  readonly sqliContexts?: readonly SqliContext[];
};

/** Output of `propose`: what the agent answered for each context. */
export interface ProposalsArtifact {
  readonly schemaVersion: '1.0.0';
  readonly headSha: string;
  readonly proposals: readonly ProposalOutcome[];
}

/** Output of `verify-static`: verified and discarded remediations plus the integrity manifest. */
export interface CandidatesArtifact {
  readonly schemaVersion: '1.0.0';
  readonly headSha: string;
  readonly remediations: readonly Remediation[];
  readonly combinedVerification: readonly VerificationResult[];
  readonly manifest: {
    /** Remediation id → SHA-256 of its patch. */
    readonly patches: Readonly<Record<string, string>>;
    /** SHA-256 of the verified patches concatenated in publication order. */
    readonly combinedPatchSha256: string;
  };
  readonly errors?: readonly RunError[];
}

/** Output of `verify-dynamic`. Written by a job that runs untrusted code: data, never trusted. */
export interface DynamicResultsArtifact {
  readonly schemaVersion: '1.0.0';
  readonly headSha: string;
  readonly combinedPatchSha256: string;
  /** Version of Node.js the install, build and tests ran with (`x.y.z`). */
  readonly nodeVersion?: string;
  /** The checks only passed without the updates made for another package (ADR-049). */
  readonly withoutParentUpdates?: true;
  readonly checks: readonly DynamicCheck[];
}

/** Integrity manifest of a chain of remediations (docs §9.2, `verify-static` step 5). */
export function buildManifest(
  remediations: readonly Remediation[],
): CandidatesArtifact['manifest'] {
  const verified = remediations.filter((r) => r.status === 'verified');
  return {
    patches: Object.fromEntries(remediations.map((r) => [r.id, r.patch.sha256])),
    combinedPatchSha256: sha256Hex(verified.map((r) => r.patch.unifiedDiff).join('\n')),
  };
}

/**
 * Checks that every patch matches its manifest hash (and so was not altered between jobs) and that
 * the verified patches combine into the recorded hash.
 */
export function manifestMismatch(candidates: CandidatesArtifact): string | null {
  for (const r of candidates.remediations) {
    if (sha256Hex(r.patch.unifiedDiff) !== r.patch.sha256) {
      return `The patch of ${r.id} does not match its recorded hash.`;
    }
    if (candidates.manifest.patches[r.id] !== r.patch.sha256) {
      return `The patch of ${r.id} does not match the manifest.`;
    }
  }
  return buildManifest(candidates.remediations).combinedPatchSha256 ===
    candidates.manifest.combinedPatchSha256
    ? null
    : 'The combined patch does not match the manifest.';
}

/** Serializes, masks and writes a validated JSON artifact. Fail-closed on schema or size errors. */
export async function writeArtifact(
  dir: string,
  fileName: string,
  schemaId: SchemaId,
  value: unknown,
): Promise<string> {
  assertSchema(schemaId, value);
  const text = maskText(JSON.stringify(value, null, 2));
  if (Buffer.byteLength(text, 'utf8') > MAX_ARTIFACT_BYTES) {
    throw new Error(`Artifact ${fileName} exceeds ${MAX_ARTIFACT_BYTES} bytes.`);
  }
  await mkdir(dir, { recursive: true });
  const path = join(dir, fileName);
  await writeFile(path, `${text}\n`, 'utf8');
  return path;
}

export async function fileSha256(path: string): Promise<string> {
  return sha256Hex(await readFile(path));
}

/**
 * Reads and schema-validates an artifact written by an earlier job (never trusted blindly). With
 * `expectedSha256` the file must also be byte for byte the one that job wrote.
 */
export async function readArtifact<T>(
  dir: string,
  fileName: string,
  schemaId: SchemaId,
  expectedSha256?: string,
): Promise<T> {
  const bytes = await readFile(join(dir, fileName));
  if (expectedSha256 !== undefined && sha256Hex(bytes) !== expectedSha256) {
    throw new EngineError(
      'ARTIFACT_SCHEMA_INVALID',
      `${fileName} is not the file the job that produced it wrote.`,
    );
  }
  const text = bytes.toString('utf8');
  return assertSchema<T>(schemaId, JSON.parse(text));
}

export interface FinalizeInput {
  readonly analysis: AnalysisArtifact;
  readonly candidates?: CandidatesArtifact;
  readonly publication: PublicationRecord;
  readonly finishedAt: string;
  readonly actionsMinutesByJob?: Record<string, number>;
  /** Tokens and cost billed by the agent provider, over every context. */
  readonly agentUsage?: ProviderUsage;
  /** Node.js version of the dynamic verification, as `verify-dynamic` reported it. */
  readonly nodeVersion?: string;
}

/** GitHub bills each job by the minute, rounded up. */
export const billableMinutes = (ms: number): number => Math.max(1, Math.ceil(ms / 60_000));

/** Final `RunRecord`: analysis facts plus the publication outcome (docs §14.3). */
export function buildRunRecord(input: FinalizeInput): RunRecord {
  const { analysis } = input;
  return {
    schemaVersion: '1.0.0',
    engine: analysis.engine,
    run: { ...analysis.run, finishedAt: input.finishedAt },
    repository: analysis.repository,
    pullRequest: analysis.pullRequest,
    mode: analysis.mode,
    ...(analysis.modeReason ? { modeReason: analysis.modeReason } : {}),
    config: analysis.config,
    analyzers: analysis.analyzers,
    findings: analysis.findings,
    decisions: analysis.decisions,
    remediations: input.candidates?.remediations ?? [],
    combinedVerification: input.candidates?.combinedVerification ?? [],
    ...(input.nodeVersion ? { dynamicVerification: { nodeVersion: input.nodeVersion } } : {}),
    publication: input.publication,
    cost: {
      actionsMinutesByJob: input.actionsMinutesByJob ?? {},
      agentTokens: {
        input:
          (input.agentUsage?.inputTokens ?? 0) +
          (input.agentUsage?.cacheReadInputTokens ?? 0) +
          (input.agentUsage?.cacheCreationInputTokens ?? 0),
        output: input.agentUsage?.outputTokens ?? 0,
      },
      estimatedAgentCostUsd: input.agentUsage?.estimatedCostUsd ?? 0,
    },
    errors: [...analysis.errors, ...(input.candidates?.errors ?? [])],
  };
}
