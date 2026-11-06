import { test } from 'node:test';
import assert from 'node:assert/strict';
import { releaseNotes } from '../scripts/release-notes.mjs';

test('release requires non-empty notes for its exact version', () => {
  const text = '# History\r\n\r\n## [0.1.2] - 2026-11-06\r\n\r\n- New update.\r\n\r\n## [0.1.1]\r\n- Older update.\r\n';
  assert.equal(releaseNotes(text, '0.1.2'), '- New update.\n');
  assert.throws(() => releaseNotes(text, '0.1.3'), /no entry/);
  assert.throws(() => releaseNotes('## [0.1.2]\n\n## [0.1.1]\n- Old', '0.1.2'), /empty/);
});
