// Prints the notes of the version in package.json, taken from CHANGELOG.md. In the workflow of a tag
// it fails if the tag is not that version. A version without a section (a rehearsal) prints the
// unreleased changes.
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const { GITHUB_REF_TYPE, GITHUB_REF_NAME } = process.env;
const isTag = GITHUB_REF_TYPE === 'tag';

if (isTag && GITHUB_REF_NAME !== `v${version}`) {
  console.error(`The tag is ${GITHUB_REF_NAME} and package.json says ${version}.`);
  process.exit(1);
}
const sections = readFileSync('CHANGELOG.md', 'utf8').split(/^## /m).slice(1);
const find = (name) => sections.find((s) => s.startsWith(`[${name}]`));
const section = find(version) ?? (isTag ? undefined : find('Unreleased'));
const notes = section
  ?.slice(section.indexOf('\n'))
  .replace(/^\[[^\]]+\]: .*$/gm, '')
  .trim();
if (!notes) {
  console.error(`CHANGELOG.md has no notes for ${version}.`);
  process.exit(1);
}
console.log(notes);
