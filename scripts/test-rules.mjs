// Runs the Opengrep rule tests of the engine's own rule pack with the pinned Opengrep binary.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const lock = JSON.parse(readFileSync('tools/tools.lock.json', 'utf8')).opengrep;
const asset = lock.assets[`${process.platform}-${process.arch}`];
if (!asset) {
  console.error(`No pinned Opengrep for ${process.platform}-${process.arch}.`);
  process.exit(1);
}
const dir = join(
  process.env.RE_TOOLS_DIR ?? join(homedir(), '.cache', 'remediation-engine', 'tools'),
  'opengrep',
  lock.version,
  `${process.platform}-${process.arch}`,
);
const bin = join(dir, 'opengrep');
const sha = (b) => createHash('sha256').update(b).digest('hex');
if (!existsSync(bin) || sha(readFileSync(bin)) !== asset.sha256) {
  mkdirSync(dir, { recursive: true });
  const bytes = Buffer.from(await (await fetch(asset.url)).arrayBuffer());
  if (sha(bytes) !== asset.sha256) {
    console.error('TOOL_CHECKSUM_MISMATCH for opengrep');
    process.exit(1);
  }
  writeFileSync(bin, bytes);
  chmodSync(bin, 0o755);
}
const r = spawnSync(
  bin,
  ['test', '--config', 'rules/javascript-typescript', 'rules/javascript-typescript'],
  { stdio: 'inherit' },
);
process.exit(r.status ?? 1);
