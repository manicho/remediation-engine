import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ToolInstaller, currentPlatform, parseToolsLock } from '../execution/index.ts';
import type { PipelineContext } from './context.ts';

/** Installer of the pinned external tools (checksum-verified, `tools/tools.lock.json`). */
export async function installTools(ctx: PipelineContext): Promise<ToolInstaller> {
  const lock = parseToolsLock(
    await readFile(join(ctx.engineRoot, 'tools', 'tools.lock.json'), 'utf8'),
  );
  return new ToolInstaller({
    lock,
    cacheDir: ctx.env['RE_TOOLS_DIR'] ?? join(homedir(), '.cache', 'remediation-engine', 'tools'),
    platform: currentPlatform(),
    runner: ctx.runner,
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
}
