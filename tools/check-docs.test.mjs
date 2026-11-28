// Run with: npm run test:tools  (node's built-in test runner)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingDocs, offenders } from './check-docs.mjs';

test('passes when docs/CHANGELOG.md is touched', () => {
  assert.deepEqual(missingDocs(['src/a.ts', 'docs/CHANGELOG.md']), []);
  assert.deepEqual(missingDocs(['docs/CHANGELOG.md']), []);
});
test('names what is missing', () => {
  assert.deepEqual(missingDocs(['src/a.ts']), ['docs/CHANGELOG.md']);
  assert.deepEqual(missingDocs([]), ['docs/CHANGELOG.md']);
});
test('another doc, or CLAUDE.md alone, is not enough; only the root docs/CHANGELOG.md counts', () => {
  assert.deepEqual(missingDocs(['CLAUDE.md', 'docs/LORE.md']), ['docs/CHANGELOG.md']);
  assert.deepEqual(missingDocs(['sub/docs/CHANGELOG.md', 'CHANGELOG.md']), ['docs/CHANGELOG.md']);
});
test('merge commits are skipped, bad commits are listed', () => {
  const c = (sha, files, merge = false) => ({ sha, subject: sha, files, merge });
  const bad = offenders([c('ok', ['docs/CHANGELOG.md']), c('bad', ['src/a.ts']), c('merge', [], true)]);
  assert.deepEqual(bad.map((b) => b.sha), ['bad']);
});
