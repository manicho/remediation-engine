import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EngineError, sha256Hex, toErrorMessage } from '../shared/index.ts';
import type { ToolRunner } from './tool-runner.ts';
import type { ToolAsset, ToolsLock } from './tools-lock.ts';

export interface InstalledTool {
  readonly name: string;
  readonly version: string;
  readonly path: string;
}

export interface ToolInstallerOptions {
  readonly lock: ToolsLock;
  readonly cacheDir: string;
  readonly platform: string;
  readonly runner: ToolRunner;
  /** Injectable for tests. */
  readonly fetchImpl?: typeof fetch;
  readonly retries?: number;
  readonly retryDelayMs?: number;
}

/** `linux-x64`, `darwin-arm64`, … */
export function currentPlatform(): string {
  return `${process.platform}-${process.arch}`;
}

/**
 * Downloads pinned external tools, verifies their SHA-256 *before* anything is extracted or
 * executed, and caches them. A cached file is verified again on every use.
 */
export class ToolInstaller {
  private readonly o: ToolInstallerOptions;

  constructor(options: ToolInstallerOptions) {
    this.o = options;
  }

  async install(name: string): Promise<InstalledTool> {
    const entry = this.o.lock[name];
    const asset = entry?.assets[this.o.platform];
    if (!entry || !asset) {
      throw new EngineError(
        'TOOL_INSTALL_FAILED',
        `No pinned asset for "${name}" on platform "${this.o.platform}".`,
      );
    }
    const dir = join(this.o.cacheDir, name, entry.version, this.o.platform);
    const archivePath = join(dir, asset.kind === 'binary' ? name : `${name}.download`);
    const binaryPath = asset.kind === 'binary' ? archivePath : join(dir, asset.binaryPath ?? name);
    await mkdir(dir, { recursive: true });

    // Reuse the cache only when the stored download still matches the pinned checksum.
    const cached = await readFile(archivePath).catch(() => undefined);
    if (cached !== undefined && sha256Hex(cached) === asset.sha256) {
      await this.finalize(asset, archivePath, binaryPath, dir);
      return { name, version: entry.version, path: binaryPath };
    }

    const bytes = await this.download(name, asset);
    const actual = sha256Hex(bytes);
    if (actual !== asset.sha256) {
      throw new EngineError(
        'TOOL_CHECKSUM_MISMATCH',
        `Checksum mismatch for ${name} ${entry.version} (${this.o.platform}): expected ${asset.sha256}, got ${actual}.`,
      );
    }
    const tmp = `${archivePath}.tmp`;
    await writeFile(tmp, bytes);
    await rename(tmp, archivePath);
    await this.finalize(asset, archivePath, binaryPath, dir);
    return { name, version: entry.version, path: binaryPath };
  }

  private async finalize(
    asset: ToolAsset,
    archivePath: string,
    binaryPath: string,
    dir: string,
  ): Promise<void> {
    if (asset.kind === 'tar.gz') {
      await rm(binaryPath, { force: true });
      const res = await this.o.runner.run({
        command: 'tar',
        args: ['-xzf', archivePath, '-C', dir, asset.binaryPath ?? ''],
        timeoutMs: 120_000,
      });
      if (res.exitCode !== 0) {
        throw new EngineError('TOOL_INSTALL_FAILED', `Could not extract ${archivePath}.`);
      }
    }
    await chmod(binaryPath, 0o755);
  }

  private async download(name: string, asset: ToolAsset): Promise<Uint8Array> {
    const doFetch = this.o.fetchImpl ?? fetch;
    // Waits of 2, 4, 8 and 16 s: GitHub can refuse downloads for longer than a few seconds (ADR-042).
    const attempts = this.o.retries ?? 5;
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await doFetch(asset.url, { redirect: 'follow' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        lastError = e;
        if (i < attempts - 1) {
          await new Promise((r) => setTimeout(r, (this.o.retryDelayMs ?? 2000) * 2 ** i));
        }
      }
    }
    throw new EngineError(
      'TOOL_INSTALL_FAILED',
      `Could not download ${name}: ${toErrorMessage(lastError)}`,
    );
  }
}
