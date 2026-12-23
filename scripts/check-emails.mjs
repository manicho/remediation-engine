// Fails if any commit author, committer or Signed-off-by uses an address other than a GitHub noreply.
// Usage: node scripts/check-emails.mjs [<rev-range>]   (default: all commits reachable from HEAD)
import { spawnSync } from 'node:child_process';

const range = process.argv[2] ?? 'HEAD';
const log = spawnSync('git', ['log', '--format=%H%x1f%ae%x1f%ce%x1f%B%x1e', range], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
if (log.status !== 0) {
  console.error(log.stderr);
  process.exit(1);
}

// `[bot]` is the account of a GitHub App, such as the one the improvement loop uses (ADR-040).
const noreply = /^(?:\d+\+)?[A-Za-z0-9-]+(?:\[bot\])?@users\.noreply\.github\.com$/;
const bots = new Set(['noreply@github.com', 'noreply@anthropic.com']);
const isAllowed = (email) => noreply.test(email) || bots.has(email);
const bad = [];

for (const record of log.stdout.split('\x1e')) {
  const [sha, authorEmail, committerEmail, body = ''] = record.trim().split('\x1f');
  if (!sha) continue;
  const emails = [authorEmail, committerEmail];
  for (const m of body.matchAll(/<([^<>\s]+@[^<>\s]+)>/g)) emails.push(m[1]);
  for (const email of emails) {
    if (!isAllowed(email)) bad.push(`${sha.slice(0, 10)}: non-noreply address found`);
  }
}

if (bad.length > 0) {
  console.error(
    'Email check failed (addresses are not printed on purpose):\n - ' +
      [...new Set(bad)].join('\n - '),
  );
  process.exit(1);
}
console.log('Email check passed: only noreply addresses in the checked commits.');
