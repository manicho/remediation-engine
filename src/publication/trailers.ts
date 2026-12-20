import type { Remediation } from '../domain/index.ts';

export const TRAILER_RUN_ID = 'Remediation-Run-Id';
export const TRAILER_FINDING_ID = 'Remediation-Finding-Id';
export const TRAILER_BASE_SHA = 'Remediation-Base-Sha';
export const TRAILER_ENGINE_VERSION = 'Remediation-Engine-Version';
export const TRAILER_MODEL = 'Remediation-Model';
export const TRAILER_PROMPT = 'Remediation-Prompt';

/** Full commit message: the conventional message plus the traceability trailers (docs §19.1). */
export function commitMessageWithTrailers(
  remediation: Remediation,
  meta: { runId: string; baseSha: string; engineVersion: string },
): string {
  return [
    remediation.commitMessage.trimEnd(),
    '',
    `${TRAILER_RUN_ID}: ${meta.runId}`,
    ...[...remediation.findingIds].sort().map((id) => `${TRAILER_FINDING_ID}: ${id}`),
    `${TRAILER_BASE_SHA}: ${meta.baseSha}`,
    `${TRAILER_ENGINE_VERSION}: ${meta.engineVersion}`,
    ...(remediation.agent
      ? [
          `${TRAILER_MODEL}: ${remediation.agent.model}`,
          `${TRAILER_PROMPT}: ${remediation.agent.promptTemplateVersion}`,
        ]
      : []),
    '',
  ].join('\n');
}

/** Every `Key: value` line of the last paragraph of a commit message, in order. */
function trailerLines(message: string): [key: string, value: string][] {
  const last =
    message
      .trimEnd()
      .split(/\n\s*\n/)
      .at(-1) ?? '';
  return last.split('\n').flatMap((line) => {
    const m = /^([A-Za-z][A-Za-z0-9-]*):\s*(.+)$/.exec(line.trim());
    return m ? [[m[1] as string, (m[2] as string).trim()] as [string, string]] : [];
  });
}

/** Trailers of a commit message. Repeated keys keep the first. */
export function parseTrailers(message: string): Record<string, string> {
  return Object.fromEntries(trailerLines(message).reverse());
}

export const trailerValues = (message: string, key: string): string[] =>
  trailerLines(message)
    .filter(([k]) => k === key)
    .map(([, value]) => value);
