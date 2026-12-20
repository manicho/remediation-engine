// Thin wrappers over the `gh` CLI. Tokens are never read, printed or passed around: `gh` owns them.
import { execFileSync } from 'node:child_process';

export function gh(args, { input, allowFailure = false } = {}) {
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    if (allowFailure) return null;
    // Do not echo stdout: it may contain API payloads. stderr carries gh's own message.
    // eslint-disable-next-line preserve-caught-error -- the cause would carry gh's raw output.
    throw new Error(
      `gh ${args.slice(0, 3).join(' ')} failed: ${
        String(e.stderr ?? '')
          .trim()
          .split('\n')[0]
      }`,
    );
  }
}

export const api = (path, args = []) => JSON.parse(gh(['api', path, ...args]) || 'null');

export function apiWithBody(method, path, body) {
  return JSON.parse(
    gh(['api', '--method', method, path, '--input', '-'], { input: JSON.stringify(body) }) ||
      'null',
  );
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Author identity for API-made commits: the GitHub noreply address, never a personal email. */
export function noreplyIdentity() {
  const user = api('user');
  return {
    login: user.login,
    name: user.name || user.login,
    email: `${user.id}+${user.login}@users.noreply.github.com`,
  };
}
