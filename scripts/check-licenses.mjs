// Verifies dependency licenses recorded in package-lock.json.
// Permissive licenses are allowed everywhere; weak copyleft (MPL-2.0) only for dev-only tooling
// that is never bundled into dist/.
import { readFileSync } from 'node:fs';

const permissive = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'Python-2.0',
]);
const devOnly = new Set(['MPL-2.0']);

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const failures = [];

/** Evaluates a simple SPDX expression: `A OR B`, `A AND B`, optional parentheses. */
function allowed(expr, isDev) {
  const ok = (id) => permissive.has(id) || (isDev && devOnly.has(id));
  const cleaned = expr.replace(/[()]/g, ' ').trim();
  return cleaned
    .split(/\s+OR\s+/)
    .some((alt) => alt.split(/\s+AND\s+/).every((id) => ok(id.trim())));
}

for (const [path, pkg] of Object.entries(lock.packages)) {
  if (path === '') continue;
  const name = path.replace(/^.*node_modules\//, '');
  if (!pkg.license) {
    failures.push(`${name}: no license declared`);
  } else if (!allowed(String(pkg.license), pkg.dev === true)) {
    failures.push(
      `${name}: license "${pkg.license}" not allowed${pkg.dev ? '' : ' for a runtime dependency'}`,
    );
  }
}

if (failures.length > 0) {
  console.error('License check failed:\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log(`License check passed (${Object.keys(lock.packages).length - 1} packages).`);
