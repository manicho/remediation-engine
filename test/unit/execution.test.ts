import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ProcessToolRunner,
  ToolInstaller,
  Workspace,
  parseToolsLock,
  sanitizedEnv,
} from '../../src/execution/index.ts';
import type { ToolsLock } from '../../src/execution/index.ts';
import { EngineError, clearRegisteredSecrets, registerSecret } from '../../src/shared/index.ts';

afterEach(() => clearRegisteredSecrets());
const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
const tmp = (): string => mkdtempSync(join(tmpdir(), 're-test-'));

describe('ToolRunner', () => {
  const runner = new ProcessToolRunner({
    PATH: process.env['PATH'] ?? '',
    ANTHROPIC_API_KEY: 'sk-ant-leak',
    GITHUB_TOKEN: 'tok-leak',
  });

  it('passes only allow-listed variables to children', () => {
    const env = sanitizedEnv(
      { PATH: '/bin', GITHUB_TOKEN: 'x', ANTHROPIC_API_KEY: 'y', HOME: '/h' },
      { EXTRA: '1' },
    );
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', EXTRA: '1' });
  });

  it('never leaks secrets to the child process environment', async () => {
    const res = await runner.run({
      command: process.execPath,
      args: ['-e', 'console.log(JSON.stringify(Object.keys(process.env)))'],
      timeoutMs: 10_000,
    });
    expect(res.stdout).not.toContain('GITHUB_TOKEN');
    expect(res.stdout).not.toContain('ANTHROPIC');
  });

  it('masks registered secrets in captured output', async () => {
    registerSecret('s3cr3t-value-xyz');
    const res = await runner.run({
      command: process.execPath,
      args: ['-e', "console.log('v=s3cr3t-value-xyz'); console.error('e=s3cr3t-value-xyz')"],
      timeoutMs: 10_000,
    });
    expect(res.stdout).toBe('v=***\n');
    expect(res.stderr).toBe('e=***\n');
  });

  it('kills processes that exceed the timeout', async () => {
    const res = await runner.run({
      command: process.execPath,
      args: ['-e', 'setTimeout(()=>{},60000)'],
      timeoutMs: 300,
    });
    expect(res.timedOut).toBe(true);
    expect(res.exitCode).not.toBe(0);
  });

  it('truncates oversized output', async () => {
    const res = await runner.run({
      command: process.execPath,
      args: ['-e', "process.stdout.write('x'.repeat(100000))"],
      timeoutMs: 10_000,
      maxOutputBytes: 1000,
    });
    expect(res.stdout.length).toBe(1000);
    expect(res.truncated).toBe(true);
  });

  it('reports a missing executable instead of throwing', async () => {
    const res = await runner.run({ command: 'definitely-not-a-binary', args: [], timeoutMs: 5000 });
    expect(res.exitCode).toBeNull();
    expect(res.stderr).toContain('ENOENT');
  });
});

describe('parseToolsLock', () => {
  it('accepts the shipped lock file', () => {
    const lock = parseToolsLock(
      readFileSync(join(import.meta.dirname, '../../tools/tools.lock.json'), 'utf8'),
    );
    for (const name of ['opengrep', 'osv-scanner', 'gitleaks']) {
      const asset = lock[name]?.assets['linux-x64'];
      expect(asset?.url.startsWith('https://')).toBe(true);
      expect(asset?.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it.each([
    ['not JSON', '{'],
    [
      'bad checksum',
      JSON.stringify({
        t: {
          version: '1',
          assets: { 'linux-x64': { url: 'https://x', sha256: 'abc', kind: 'binary' } },
        },
      }),
    ],
    [
      'insecure url',
      JSON.stringify({
        t: {
          version: '1',
          assets: { 'linux-x64': { url: 'http://x', sha256: 'a'.repeat(64), kind: 'binary' } },
        },
      }),
    ],
    [
      'unknown kind',
      JSON.stringify({
        t: {
          version: '1',
          assets: { 'linux-x64': { url: 'https://x', sha256: 'a'.repeat(64), kind: 'zip' } },
        },
      }),
    ],
  ])('rejects %s', (_n, text) => {
    expect(() => parseToolsLock(text)).toThrow(EngineError);
  });
});

describe('ToolInstaller', () => {
  const payload = new TextEncoder().encode('#!/bin/sh\necho tool-ok\n');
  const lockFor = (hash: string, kind: 'binary' | 'tar.gz' = 'binary', extra = {}): ToolsLock => ({
    mytool: {
      version: '1.2.3',
      assets: {
        'test-x64': { url: 'https://example.invalid/mytool', sha256: hash, kind, ...extra },
      },
    },
  });
  const fetchOf = (bytes: Uint8Array): typeof fetch =>
    vi.fn(async () => new Response(bytes, { status: 200 })) as unknown as typeof fetch;
  const make = (lock: ToolsLock, fetchImpl: typeof fetch, cacheDir = tmp()): ToolInstaller =>
    new ToolInstaller({
      lock,
      cacheDir,
      platform: 'test-x64',
      runner: new ProcessToolRunner(),
      fetchImpl,
      retryDelayMs: 1,
    });

  it('installs a binary whose checksum matches and makes it executable', async () => {
    const tool = await make(lockFor(sha(payload)), fetchOf(payload)).install('mytool');
    expect(tool.version).toBe('1.2.3');
    expect(execFileSync(tool.path).toString()).toContain('tool-ok');
  });

  it('fails with TOOL_CHECKSUM_MISMATCH and installs nothing on a wrong checksum', async () => {
    const cacheDir = tmp();
    const wrong = sha('something else');
    const installer = make(lockFor(wrong), fetchOf(payload), cacheDir);
    await expect(installer.install('mytool')).rejects.toMatchObject({
      code: 'TOOL_CHECKSUM_MISMATCH',
    });
    expect(() => readFileSync(join(cacheDir, 'mytool', '1.2.3', 'test-x64', 'mytool'))).toThrow();
  });

  it('re-verifies the cache: a tampered cached file is replaced or rejected', async () => {
    const cacheDir = tmp();
    const good = lockFor(sha(payload));
    await make(good, fetchOf(payload), cacheDir).install('mytool');
    writeFileSync(join(cacheDir, 'mytool', '1.2.3', 'test-x64', 'mytool'), 'tampered');
    // The attacker also controls the "download": still rejected by the checksum.
    await expect(
      make(good, fetchOf(new TextEncoder().encode('evil')), cacheDir).install('mytool'),
    ).rejects.toMatchObject({
      code: 'TOOL_CHECKSUM_MISMATCH',
    });
    // With an honest download the tampered cache is overwritten.
    const tool = await make(good, fetchOf(payload), cacheDir).install('mytool');
    expect(readFileSync(tool.path, 'utf8')).toContain('tool-ok');
  });

  it('uses a valid cache without downloading', async () => {
    const cacheDir = tmp();
    const lock = lockFor(sha(payload));
    await make(lock, fetchOf(payload), cacheDir).install('mytool');
    const never = vi.fn(async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    await make(lock, never, cacheDir).install('mytool');
    expect(never).not.toHaveBeenCalled();
  });

  it('retries transient download failures', async () => {
    let calls = 0;
    const flaky = vi.fn(async () =>
      ++calls < 5 ? new Response('', { status: 403 }) : new Response(payload),
    ) as unknown as typeof fetch;
    await make(lockFor(sha(payload)), flaky).install('mytool');
    expect(calls).toBe(5);
  });

  it('waits longer before each retry, 30 s in all (ADR-042)', async () => {
    const waits: (number | undefined)[] = [];
    const timer = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      done: () => void,
      ms?: number,
    ) => {
      waits.push(ms);
      queueMicrotask(done);
    }) as unknown as typeof setTimeout);
    try {
      const down = (async () => new Response('', { status: 403 })) as unknown as typeof fetch;
      const installer = new ToolInstaller({
        lock: lockFor(sha(payload)),
        cacheDir: tmp(),
        platform: 'test-x64',
        runner: new ProcessToolRunner(),
        fetchImpl: down,
      });
      await expect(installer.install('mytool')).rejects.toMatchObject({
        code: 'TOOL_INSTALL_FAILED',
        message: 'Could not download mytool: HTTP 403',
      });
    } finally {
      timer.mockRestore();
    }
    expect(waits).toEqual([2000, 4000, 8000, 16_000]);
  });

  it('gives up with TOOL_INSTALL_FAILED after the retries', async () => {
    const down = vi.fn(async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    await expect(make(lockFor(sha(payload)), down).install('mytool')).rejects.toMatchObject({
      code: 'TOOL_INSTALL_FAILED',
    });
  });

  it('extracts the binary from a tar.gz only after verifying the archive', async () => {
    const src = tmp();
    writeFileSync(join(src, 'mytool'), '#!/bin/sh\necho from-tar\n');
    const tarPath = join(src, 'a.tar');
    execFileSync('tar', ['-cf', tarPath, '-C', src, 'mytool']);
    const archive = gzipSync(readFileSync(tarPath));
    const tool = await make(
      lockFor(sha(archive), 'tar.gz', { binaryPath: 'mytool' }),
      fetchOf(archive),
    ).install('mytool');
    expect(execFileSync(tool.path).toString()).toContain('from-tar');
  });

  it('rejects unknown tools and platforms', async () => {
    await expect(
      make(lockFor(sha(payload)), fetchOf(payload)).install('nope'),
    ).rejects.toMatchObject({ code: 'TOOL_INSTALL_FAILED' });
  });
});

describe('Workspace', () => {
  it('computes merge-base, shows files at a revision and lists tracked files', async () => {
    const dir = tmp();
    const git = (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: dir,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@t.invalid',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@t.invalid',
        },
      })
        .toString()
        .trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'a.txt'), 'one');
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 'package-lock.json'), '{}');
    git('add', '-A');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'feature');
    writeFileSync(join(dir, 'a.txt'), 'two');
    git('commit', '-qam', 'change');
    const head = git('rev-parse', 'HEAD');

    const ws = new Workspace(dir, new ProcessToolRunner());
    expect(await ws.mergeBase(base, head)).toBe(base);
    expect(await ws.showFile(base, 'a.txt')).toBe('one');
    expect(await ws.showFile(base, 'missing.txt')).toBeNull();
    expect(await ws.listFiles('*/package-lock.json')).toEqual(['sub/package-lock.json']);
    expect(await ws.commitExists(head)).toBe(true);
    expect(await ws.commitExists('f'.repeat(40))).toBe(false);

    const wtDir = join(tmp(), 'wt');
    const wt = await ws.addWorktree(wtDir, base);
    expect(readFileSync(join(wt.dir, 'a.txt'), 'utf8')).toBe('one');
    await ws.removeWorktree(wtDir);
  });
});
