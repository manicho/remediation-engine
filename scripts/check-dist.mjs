// Fails if dist/ is not exactly what a fresh build produces (dist/ is versioned in git).
import { spawnSync } from 'node:child_process';

const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });

const build = run('node', ['scripts/build.mjs']);
if (build.status !== 0) {
  console.error(build.stderr || build.stdout);
  process.exit(1);
}
run('git', ['add', '--intent-to-add', 'dist']);
const diff = run('git', ['diff', '--exit-code', '--stat', '--', 'dist']);
if (diff.status !== 0) {
  console.error('dist/ is out of date. Run `npm run build` and commit the result.\n' + diff.stdout);
  process.exit(1);
}
console.log('dist/ is up to date.');
