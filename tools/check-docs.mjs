#!/usr/bin/env node
// Docs gate: every commit must touch CLAUDE.md AND something under docs/.
// Modes:
//   node tools/check-docs.mjs --staged            what is about to be committed (pre-commit hook)
//   node tools/check-docs.mjs --push              commits being pushed, refs read from stdin (pre-push hook)
//   node tools/check-docs.mjs <base>..<head>      every commit in a range (CI)
// Merge commits are skipped (they carry no change of their own). See docs/GIT_CHECKS.md.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

/** What a set of changed paths is missing: [] when it satisfies the gate. */
export function missingDocs(files) {
  const missing = [];
  if (!files.includes('CLAUDE.md')) missing.push('CLAUDE.md');
  if (!files.some((f) => f.startsWith('docs/'))) missing.push('a file under docs/');
  return missing;
}

/** commits: [{ sha, subject, files, merge }] -> the ones that break the gate, with what each lacks. */
export function offenders(commits) {
  return commits
    .filter((c) => !c.merge)
    .map((c) => ({ ...c, missing: missingDocs(c.files) }))
    .filter((c) => c.missing.length > 0);
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const lines = (s) => (s ? s.split('\n').filter(Boolean) : []);
const ZERO = /^0+$/;

function commitInfo(sha) {
  return {
    sha,
    subject: git('log', '-1', '--format=%s', sha),
    merge: lines(git('log', '-1', '--format=%P', sha).split(' ').join('\n')).length > 1,
    files: lines(git('diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', sha)),
  };
}

function report(bad, what) {
  if (bad.length === 0) return 0;
  console.error(`\ndocs check failed: ${what} must touch CLAUDE.md and a file under docs/ (see docs/GIT_CHECKS.md)\n`);
  for (const c of bad) console.error(`  ${c.sha ? c.sha.slice(0, 8) : '(staged)'} ${c.subject ?? ''}\n    missing: ${c.missing.join(' and ')}`);
  console.error('\nUpdate CLAUDE.md (change log / the section you touched) and the matching doc in docs/, then retry.');
  console.error('Emergency bypass for a local commit or push: add --no-verify (CI will still check it).\n');
  return 1;
}

function main(argv) {
  const arg = argv[0];
  if (arg === '--staged') {
    const files = lines(git('diff', '--cached', '--name-only', '--no-renames'));
    if (files.length === 0) return 0; // nothing staged (e.g. an empty merge): git will stop it anyway
    const missing = missingDocs(files);
    return report(missing.length ? [{ missing }] : [], 'this commit');
  }
  if (arg === '--push') {
    // stdin: "<local ref> <local sha> <remote ref> <remote sha>" per ref being pushed
    const bad = [];
    for (const row of lines(readFileSync(0, 'utf8'))) {
      const [, local, , remote] = row.split(' ');
      if (!local || ZERO.test(local)) continue; // deleting a ref
      const shas = ZERO.test(remote)
        ? lines(git('rev-list', local, '--not', '--remotes')) // new branch: only what no remote has yet
        : lines(git('rev-list', `${remote}..${local}`));
      bad.push(...offenders(shas.map(commitInfo)));
    }
    return report(bad, 'every pushed commit');
  }
  if (arg && arg.includes('..')) {
    const [base, head] = arg.split('..');
    // a brand-new branch or a first push gives an all-zero base: check just the tip
    let shas;
    try {
      shas = ZERO.test(base) ? [head] : lines(git('rev-list', arg));
    } catch {
      shas = [head]; // base is unknown here (force-push, shallow clone): check the tip only
    }
    return report(offenders(shas.map(commitInfo)), 'every commit in the range');
  }
  console.error('usage: check-docs.mjs --staged | --push | <base>..<head>');
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
