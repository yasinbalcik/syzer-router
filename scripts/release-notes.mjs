import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export function releaseNotes(changelog, version) {
  const heading = `## [${version}]`;
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex(line => line === heading || line.startsWith(heading + ' - '));
  if (start < 0) throw new Error(`CHANGELOG.md has no entry for ${version}.`);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  const notes = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
  if (!notes) throw new Error(`CHANGELOG.md entry for ${version} is empty.`);
  return notes + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  mkdirSync('dist', { recursive: true });
  writeFileSync('dist/release-notes.md', releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), version));
}
