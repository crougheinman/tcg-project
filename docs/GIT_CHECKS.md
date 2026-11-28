# Git checks

## The docs gate

**Every commit must touch `CLAUDE.md` and at least one file under `docs/`.** `CLAUDE.md` is the repo's working
memory (rules, mechanics, change log) and `docs/` holds the deeper write-ups (`LORE.md`, `card-art.md`,
`MECHANICS_PLAN.md`, ...). A change that touches neither has left something undocumented. The gate is enforced
in three places, all running the same script, `tools/check-docs.mjs`:

| Where | When | What it checks |
|---|---|---|
| `.githooks/pre-commit` | `git commit` | the staged files |
| `.githooks/pre-push` | `git push` | every commit that is about to leave (a new branch: the commits no remote has yet) |
| `.github/workflows/ci.yml`, job `docs` | PRs and pushes to `main` | every commit in the PR, or in the pushed range |

Rules:

- `CLAUDE.md` means the root file only; `docs/` means a path starting with `docs/`.
- **Merge commits are skipped** (they carry no change of their own).
- A failing check names the commit and what it lacks (`CLAUDE.md`, a file under `docs/`, or both).
- This makes "commit by concern" stricter: a pure-assets commit (card art, say) must still carry its doc line, for
  example the change-log entry in `CLAUDE.md` plus the matching `docs/card-art.md` update. Prefer one commit per
  concern that includes its docs over separate "art" and "docs" commits.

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

`CLAUDE.md` states "update this file with every change"; this gate makes that rule mechanical instead of relying on
memory. The commit that introduced it is the first one it would have passed.
