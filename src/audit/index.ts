/**
 * Builds and validates the run record and writes evidence artifacts.
 *
 * Public API of the `audit` module. Other modules must import from this file only.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PublicationRecord, RunRecord } from '../domain/index.ts';
import { assertSchema, maskText } from '../shared/index.ts';
import type { SchemaId } from '../shared/index.ts';

export const MODULE_NAME = 'audit' as const;

/** Artifacts of one run must stay small (docs §25.4, guardrail 6). */
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;

export const ARTIFACT_FILES = {
  analysis: 'analysis.json',
  'remediation-run': 'remediation-run.json',
} as const;

/** The analysis artifact is a partial run record: it lacks only what `publish` adds. */
export type AnalysisArtifact = Omit<
  RunRecord,
  'remediations' | 'combinedVerification' | 'publication' | 'cost'
> & { readonly hasCandidates?: boolean; readonly hasSqliCandidates?: boolean };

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

/** Reads and schema-validates an artifact written by an earlier job (never trusted blindly). */
export async function readArtifact<T>(
  dir: string,
  fileName: string,
  schemaId: SchemaId,
): Promise<T> {
  const text = await readFile(join(dir, fileName), 'utf8');
  return assertSchema<T>(schemaId, JSON.parse(text));
}

export interface FinalizeInput {
  readonly analysis: AnalysisArtifact;
  readonly publication: PublicationRecord;
  readonly finishedAt: string;
  readonly actionsMinutesByJob?: Record<string, number>;
}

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
    remediations: [],
    combinedVerification: [],
    publication: input.publication,
    cost: {
      actionsMinutesByJob: input.actionsMinutesByJob ?? {},
      agentTokens: { input: 0, output: 0 },
      estimatedAgentCostUsd: 0,
    },
    errors: analysis.errors,
  };
}
