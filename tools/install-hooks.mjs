// Points git at the tracked hooks in .githooks/. Runs from `npm install` (prepare); never fails the install
// (no git checkout on a build server, for example).
import { execFileSync } from 'node:child_process';
try {
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' });
  console.log('git hooks: core.hooksPath = .githooks (docs gate on commit and push)');
} catch {
  /* not a git checkout: nothing to install */
}
