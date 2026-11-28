// Run with: npm run test:tools  (node's built-in test runner)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingDocs, offenders } from './check-docs.mjs';

test('passes when both CLAUDE.md and a docs/ file are touched', () => {
  assert.deepEqual(missingDocs(['src/a.ts', 'CLAUDE.md', 'docs/LORE.md']), []);
});
test('names what is missing', () => {
  assert.deepEqual(missingDocs(['CLAUDE.md', 'src/a.ts']), ['a file under docs/']);
  assert.deepEqual(missingDocs(['docs/x.md', 'src/a.ts']), ['CLAUDE.md']);
  assert.deepEqual(missingDocs(['src/a.ts']), ['CLAUDE.md', 'a file under docs/']);
});
test('only the root CLAUDE.md and docs/ itself count', () => {
  assert.deepEqual(missingDocs(['docs-old/x.md', 'sub/CLAUDE.md']), ['CLAUDE.md', 'a file under docs/']);
});
test('merge commits are skipped, bad commits are listed', () => {
  const c = (sha, files, merge = false) => ({ sha, subject: sha, files, merge });
  const bad = offenders([c('ok', ['CLAUDE.md', 'docs/a.md']), c('bad', ['src/a.ts']), c('merge', [], true)]);
  assert.deepEqual(bad.map((b) => b.sha), ['bad']);
});
