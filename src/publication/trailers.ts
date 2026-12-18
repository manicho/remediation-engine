import type { Remediation } from '../domain/index.ts';

export const TRAILER_RUN_ID = 'Remediation-Run-Id';
export const TRAILER_FINDING_ID = 'Remediation-Finding-Id';
export const TRAILER_BASE_SHA = 'Remediation-Base-Sha';
export const TRAILER_ENGINE_VERSION = 'Remediation-Engine-Version';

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
    '',
  ].join('\n');
}

/** Trailers of a commit message (last paragraph, `Key: value` lines). Repeated keys keep the first. */
export function parseTrailers(message: string): Record<string, string> {
  const paragraphs = message.trimEnd().split(/\n\s*\n/);
  const last = paragraphs[paragraphs.length - 1] ?? '';
  const out: Record<string, string> = {};
  for (const line of last.split('\n')) {
    const m = /^([A-Za-z][A-Za-z0-9-]*):\s*(.+)$/.exec(line.trim());
    if (m && out[m[1] as string] === undefined) out[m[1] as string] = (m[2] as string).trim();
  }
  return out;
}
