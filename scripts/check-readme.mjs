// Guards README.md against turning into an activity log (see docs/adr/ADR-014).
import { readFileSync } from 'node:fs';

const readme = readFileSync('README.md', 'utf8');
const problems = [];

const forbiddenHeading =
  /^#{1,6}\s*(progress|changelog|change log|todo|to-do|status log|activity|history|what'?s new|updates?|release notes|work log|session)\b/im;
const heading = readme.match(forbiddenHeading);
if (heading) problems.push(`log-style heading: "${heading[0].trim()}" (use CHANGELOG.md)`);

const isoDate = readme.match(/\b20\d{2}-\d{2}-\d{2}\b/);
if (isoDate) problems.push(`dated activity entry: "${isoDate[0]}"`);

const checklist = readme.match(/^\s*[-*]\s*\[[ xX]\]/m);
if (checklist) problems.push('task checklist found (progress tracking belongs in issues)');

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (/pre-release/i.test(readme) !== version.startsWith('0.')) {
  problems.push(`README must state the pre-release status only before 1.0.0 (now ${version})`);
}
if (!/^# /m.test(readme)) problems.push('README must start with a title');

if (problems.length > 0) {
  console.error('README check failed:\n - ' + problems.join('\n - '));
  process.exit(1);
}
console.log('README check passed.');
