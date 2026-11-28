# Git checks

## The docs gate

**Every commit must add an entry to `docs/CHANGELOG.md`.** The change log is the repo's record of what changed, why and what was and was
not verified; `CLAUDE.md` (rules, commands, conventions) and the rest of `docs/` are updated when a change touches what they describe,
but the log entry is never optional. (Until Phase 1 of `docs/REFACTOR_PLAN.md` the rule was "touch `CLAUDE.md` and a file under
`docs/`", with the log inside `CLAUDE.md`; moving the log made that rule force pointless edits, so the gate now names the log.)
The gate is enforced in three places, all running the same script, `tools/check-docs.mjs`:

| Where | When | What it checks |
|---|---|---|
| `.githooks/pre-commit` | `git commit` | the staged files |
| `.githooks/pre-push` | `git push` | every commit that is about to leave (a new branch: the commits no remote has yet) |
| `.github/workflows/ci.yml`, job `docs` | PRs and pushes to `main` | every commit in the PR, or in the pushed range |

Rules:

- Only the file `docs/CHANGELOG.md` at the repo root satisfies the gate (not another doc, not `CLAUDE.md` alone).
- **Merge commits are skipped** (they carry no change of their own).
- A failing check names the commit and what it lacks.
- This makes "commit by concern" stricter: a pure-assets commit (card art, say) must still carry its changelog entry. Prefer one commit
  per concern that includes its entry over separate "art" and "docs" commits.

## Setup

The hooks live in `.githooks/` and are switched on by `npm install` (the `prepare` script runs
`tools/install-hooks.mjs`, which sets `core.hooksPath`). To do it by hand: `npm run hooks`. Nothing else is needed;
the scripts are plain Node (no dependencies) and work on Windows, macOS and Linux.

## Bypass

- Locally, `git commit --no-verify` / `git push --no-verify` skip the hooks (an emergency only).
- CI has **no bypass**: a commit that lacks the docs fails the `docs` job. Fix it by amending or adding the docs to
  that commit (or squashing it into a commit that has them) before pushing.

## Commands

```bash
npm run check:docs -- <base>..<head>   # check a range, e.g. origin/main..HEAD
npm run test:tools                     # the script's own tests (node's built-in runner)
```

## Why it was added

The owner's rule is "document every change"; this gate makes that mechanical instead of relying on memory.
