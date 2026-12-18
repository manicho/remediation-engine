import { spawn } from 'node:child_process';
import { maskText } from '../shared/index.ts';

export interface ToolCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly timeoutMs: number;
  /** Extra variables on top of the allow-listed environment. Never pass secrets here. */
  readonly env?: Readonly<Record<string, string>>;
  /** Cap per stream; the excess is dropped and `truncated` is set. Default 1 MiB. */
  readonly maxOutputBytes?: number;
  readonly stdin?: string;
  /**
   * Run in its own process group and kill the whole tree on timeout or exit. For commands that
   * execute code of the pull request, which may leave children holding the output pipes.
   */
  readonly killTree?: boolean;
  /** Keep the last bytes of each stream instead of the first ones when the cap is exceeded. */
  readonly keepTail?: boolean;
}

export interface ToolResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly durationMs: number;
}

export interface ToolRunner {
  run(cmd: ToolCommand): Promise<ToolResult>;
}

/** Variables passed to child processes; everything else (tokens, API keys) is dropped. */
export const ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'CI',
  'RUNNER_TEMP',
  'RUNNER_OS',
  'RUNNER_ARCH',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
] as const;

export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

export function sanitizedEnv(
  base: NodeJS.ProcessEnv,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ENV_ALLOWLIST) {
    const value = base[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...extra };
}

/** Spawns processes with a timeout, a sanitized environment, masked and size-capped output. */
export class ProcessToolRunner implements ToolRunner {
  private readonly baseEnv: NodeJS.ProcessEnv;

  constructor(baseEnv: NodeJS.ProcessEnv = process.env) {
    this.baseEnv = baseEnv;
  }

  run(cmd: ToolCommand): Promise<ToolResult> {
    const started = Date.now();
    const cap = cmd.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    return new Promise((resolve) => {
      const child = spawn(cmd.command, [...cmd.args], {
        cwd: cmd.cwd,
        env: sanitizedEnv(this.baseEnv, cmd.env),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: cmd.killTree === true,
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let outBytes = 0;
      let errBytes = 0;
      let truncated = false;
      let timedOut = false;

      const collect = (chunks: Buffer[], size: number, chunk: Buffer): number => {
        if (cmd.keepTail) {
          chunks.push(chunk);
          let total = size + chunk.length;
          while (total > cap) {
            truncated = true;
            const first = chunks[0] as Buffer;
            const excess = total - cap;
            if (first.length <= excess) chunks.shift();
            else chunks[0] = first.subarray(excess);
            total -= Math.min(first.length, excess);
          }
          return total;
        }
        const room = cap - size;
        if (room <= 0) {
          truncated = true;
          return size;
        }
        if (chunk.length > room) {
          chunks.push(chunk.subarray(0, room));
          truncated = true;
          return cap;
        }
        chunks.push(chunk);
        return size + chunk.length;
      };
      child.stdout.on('data', (c: Buffer) => (outBytes = collect(out, outBytes, c)));
      child.stderr.on('data', (c: Buffer) => (errBytes = collect(err, errBytes, c)));

      const kill = (): void => {
        if (!cmd.killTree || child.pid === undefined) {
          child.kill('SIGKILL');
          return;
        }
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // The group is already gone.
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, cmd.timeoutMs);
      let drain: NodeJS.Timeout | undefined;
      if (cmd.killTree) {
        // A process that survived (or left the group) must not keep the pipes, and us, open.
        child.on('exit', () => {
          drain = setTimeout(() => {
            kill();
            child.stdout.destroy();
            child.stderr.destroy();
          }, 5_000);
        });
      }

      const finish = (exitCode: number | null, spawnError?: string): void => {
        clearTimeout(timer);
        clearTimeout(drain);
        if (cmd.killTree) kill();
        resolve({
          exitCode,
          stdout: maskText(Buffer.concat(out).toString('utf8')),
          stderr: maskText(spawnError ? `${spawnError}\n` : Buffer.concat(err).toString('utf8')),
          timedOut,
          truncated,
          durationMs: Date.now() - started,
        });
      };
      child.on('error', (e) => finish(null, e.message));
      child.on('close', (code) => finish(code));
      child.stdin.on('error', () => undefined);
      child.stdin.end(cmd.stdin ?? '');
    });
  }
}
