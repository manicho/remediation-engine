/**
 * Host boundary: tool runner, tool installer with SHA-256 verification, and workspace handling.
 *
 * Public API of the `execution` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'execution' as const;

export { ToolInstaller, currentPlatform } from './tool-installer.ts';
export type { InstalledTool, ToolInstallerOptions } from './tool-installer.ts';
export { npmrcMinReleaseAgeDays, projectMinReleaseAgeDays, runNpm, safeNpmrc } from './npm.ts';
export {
  DEFAULT_MAX_OUTPUT_BYTES,
  ENV_ALLOWLIST,
  ProcessToolRunner,
  sanitizedEnv,
} from './tool-runner.ts';
export type { ToolCommand, ToolResult, ToolRunner } from './tool-runner.ts';
export { parseToolsLock } from './tools-lock.ts';
export type { ToolAsset, ToolEntry, ToolsLock } from './tools-lock.ts';
export { Workspace } from './workspace.ts';
