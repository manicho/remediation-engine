import { PROMPT_TEMPLATE_VERSION } from '../domain/index.ts';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpengrepAnalyzer } from '../analyzers/index.ts';
import type { AnalysisArtifact, ProposalsArtifact } from '../audit/index.ts';
import type { EffectiveConfig, SqliRemediation } from '../domain/index.ts';
import { Workspace } from '../execution/index.ts';
import { applyProposal, sqliCommitMessage, sqliRemediationId } from '../remediation/index.ts';
import { sha256Hex } from '../shared/index.ts';
import { parseDiffFiles, verifySqli } from '../verification/index.ts';
import { targetDir } from './analyze.ts';
import type { PipelineContext } from './context.ts';
import { installTools } from './tools.ts';

/**
 * Builds one patch per proposal and verifies it (V1–V4, V6, V7) on a scratch worktree of the head.
 * Calls of one file are fixed from last to first, so the planned offsets stay valid.
 */
export async function verifySqliProposals(
  ctx: PipelineContext,
  analysis: AnalysisArtifact,
  config: EffectiveConfig,
  proposals: ProposalsArtifact,
): Promise<SqliRemediation[]> {
  const codes = new Map(
    proposals.proposals.flatMap((p) => (p.status === 'proposed' ? [[p.findingId, p]] : [])),
  );
  const planned = analysis.decisions
    .flatMap((d) => {
      if (d.action !== 'remediate' || d.plan.kind !== 'sqli') return [];
      const proposal = codes.get(d.findingId);
      return proposal ? [{ plan: d.plan, proposal }] : [];
    })
    .sort(
      (a, b) =>
        a.plan.filePath.localeCompare(b.plan.filePath) ||
        b.plan.callRange.start - a.plan.callRange.start,
    );
  if (planned.length === 0) return [];

  const opengrepBin = await (await installTools(ctx)).install('opengrep');
  const opengrep = new OpengrepAnalyzer({
    binaryPath: opengrepBin.path,
    toolVersion: opengrepBin.version,
    rulesDir: join(ctx.engineRoot, 'rules', 'javascript-typescript'),
    runner: ctx.runner,
  });
  const head = new Workspace(targetDir(ctx), ctx.runner);
  const headSha = analysis.pullRequest.headSha;
  const dir = join(ctx.env['RUNNER_TEMP'] ?? tmpdir(), `re-sqli-${process.pid}`);
  const scratch = await head.addWorktree(dir, headSha);
  const scan = async (filePath: string) => {
    const res = await opengrep.analyze({
      workspaceDir: scratch.dir,
      revision: { sha: headSha, role: 'patched' },
      config,
      targets: [filePath],
    });
    return res.status === 'completed' ? res.findings : null;
  };

  const out: SqliRemediation[] = [];
  try {
    for (const { plan, proposal } of planned) {
      const original = await head.showFile(headSha, plan.filePath);
      const file = join(scratch.dir, plan.filePath);
      const current = await readFile(file, 'utf8');
      await writeFile(file, applyProposal(original ?? '', current, plan, proposal.code), 'utf8');
      const unifiedDiff = await scratch.diff();
      await scratch.reset();
      const changed = parseDiffFiles(unifiedDiff);
      out.push(
        await verifySqli({
          scratch,
          maxChangedLines: config.codeRemediation.sqli.maxChangedLines,
          scan,
          remediation: {
            id: sqliRemediationId(proposal.findingId),
            findingIds: [proposal.findingId],
            remediatorId: 'sqli-parameterize',
            plan,
            patch: {
              unifiedDiff,
              sha256: sha256Hex(unifiedDiff),
              changedFiles: changed.map((f) => f.path),
              changedLines: changed
                .flatMap((f) => f.lines)
                .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l)).length,
            },
            commitMessage: sqliCommitMessage(plan),
            verification: [],
            status: 'candidate',
            agent: {
              model: proposal.model ?? config.agent.model,
              promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
              contextSha256: proposal.contextSha256 ?? '',
              usage: proposal.usage ?? { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 },
              rationale: proposal.rationale,
              ...(proposal.caseClass ? { caseClass: proposal.caseClass } : {}),
              ...(proposal.escalations?.length ? { escalations: proposal.escalations } : {}),
            },
          },
        }),
      );
    }
  } finally {
    await head.removeWorktree(dir).catch(() => undefined);
  }
  return out;
}
