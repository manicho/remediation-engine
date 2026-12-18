// Validates Conventional Commits + DCO for a revision range, and optionally a PR title.
// Usage: node scripts/check-commits.mjs <rev-range> [--title "<pr title>"]
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const titleIdx = args.indexOf('--title');
const title = titleIdx >= 0 ? args[titleIdx + 1] : undefined;
const range = args.find((a, i) => !a.startsWith('--') && i !== titleIdx + 1);

const types = 'feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert|security';
const conventional = new RegExp(`^(${types})(\\([a-z0-9][a-z0-9._/-]*\\))?!?: \\S.{0,99}$`);
const problems = [];

if (title !== undefined && !conventional.test(title)) {
  problems.push(`PR title is not a Conventional Commit: "${title}"`);
}

if (range) {
  const log = spawnSync('git', ['log', '--no-merges', '--format=%H%x1f%an%x1f%B%x1e', range], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (log.status !== 0) {
    console.error(log.stderr);
    process.exit(1);
  }
  for (const record of log.stdout.split('\x1e')) {
    const [sha, , body = ''] = record.trim().split('\x1f');
    if (!sha) continue;
    const subject = body.split('\n')[0] ?? '';
    const short = sha.slice(0, 10);
    if (!conventional.test(subject))
      problems.push(`${short}: subject is not a Conventional Commit: "${subject}"`);
    if (!/^Signed-off-by: .+ <[^<>\s]+>$/m.test(body))
      problems.push(`${short}: missing DCO "Signed-off-by" trailer`);
  }
}

if (problems.length > 0) {
  console.error('Commit check failed:\n - ' + problems.join('\n - '));
  process.exit(1);
}
console.log('Commit check passed (Conventional Commits + DCO).');
