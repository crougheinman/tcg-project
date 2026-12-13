# Accounts and saved progress: plan

**Status: proposed (2026-12-13), nothing built.** This is a plan only; no code, migration or dashboard setting has been changed. It
answers "do we need an account system?": not for playing the AI or friends by room code, but yes once progress should survive a cleared
browser or follow a player to another device, and again, properly, when ranking arrives.

## Where the game stands

- **Saved today, on the device only** (`localStorage`): custom decks (`custom-decks`, `src/cards/customDecks.ts`), settings (`muted`,
  `depth`, `guided`, `showLog`, `shareStats`), the in-flight online match (`pvp-match`, `src/net/resume.ts`) and the stats outbox
  (`matchStatsOutbox`, `src/stats/send.ts`).
- **Does not exist:** win / loss history, unlocks, achievements, any progression. "Saving progress" therefore first needs a definition
  (below).
- **Supabase today:** Realtime (queue, ready room, lockstep match) plus ONE insert-only table, `match_stats`, written with the public key
  (`docs/MATCH_STATS.md`). There is no sign-in anywhere (`src/net/supabase.ts` calls `createClient` with the publishable key and nothing else).

## Proposal

**Anonymous sign-in first, accounts later.** `supabase.auth.signInAnonymously()` (present in the installed `@supabase/supabase-js`
2.108.2) gives each device a real user id, so row-level security (RLS) can say "you only see your own rows". Later the SAME id is upgraded to
a full account with `updateUser` (email) or `linkIdentity` (Google / Apple) and keeps its data. Ranking then becomes an upgrade, not a rebuild.

**Progress in v1** (to be confirmed, see the questions):

- custom decks;
- settings;
- a win / loss record per deck and difficulty against the AI;
- a short match history (last N);
- a "tutorial done" flag.

In-flight matches are not saved.

**Local-first sync.** The game keeps reading local storage, so vs-AI play works offline and nothing waits on the network. A sync layer
pulls and pushes in the background. Decks merge last-write-wins by `updated_at`, with a deleted-deck marker so deletions sync; settings merge
per key. On first sign-in the existing local decks are uploaded, so current players lose nothing.

## Phases

0. **Decisions and dashboard setup (owner).** Answer the open questions; in Supabase enable anonymous sign-ins and CAPTCHA for them. No code.
1. **Foundations.** `src/account/` (a session layer behind a swappable seam like `getTransport()`, with an in-memory fake for tests). One new
   migration (never edit one that has run) adds `profiles` and `saved_decks` with RLS `auth.uid() = user_id` for select / insert / update /
   delete. The pglite check (`tools/qa/stats-sql.cjs`) is extended to prove user A cannot read or write user B's rows and that the public key
   cannot touch these tables. Limits (30-card decks, copy limit) are checked in the database and compared to `validateDeck` by a test, the way
   `validate.ts` and the stats migration are.
2. **Decks and settings sync.** The first-run upload, a "progress saved" indicator in the game menu, and a switch in the spirit of Share Stats.
3. **Records and history.** The per-match record the stats tracker already builds feeds a per-user table. Every place an action is applied must
   feed it (the `stats.step` rule in `CLAUDE.md`), including the rejoin replay.
4. **Link to email or Google (moving devices).** Needs an "identity already exists: merge or replace?" flow. In the Capacitor build, Google login
   needs deep-link setup, and Apple sign-in is required on iOS if any other social login is offered.
5. **Ranking (later, separate plan).** Online play is client-authoritative lockstep today: both clients trust each other. Ranked results need the
   server to verify them. The engine is deterministic, so a server function could replay the submitted action log and check the winner. Then a
   rating table, a leaderboard and display-name moderation.

## Risks and costs

- **Lost data.** An anonymous id lives in browser storage: clearing site data loses it until the player links an account. The UI must nudge
  "back up your progress".
- **Bot sign-ups.** Anonymous sign-ins can be farmed: CAPTCHA, rate limits, and a cleanup job for stale anonymous users are needed.
- **Privacy.** Once emails are stored: a privacy policy and a "delete my data" path. Keeping `match_stats` anonymous and NOT tying it to a user
  id keeps today's promise (decide explicitly).
- **No engine change.** This touches no rules, so the golden trace and the fuzz oracle stay valid. Verification would be unit tests seen failing
  without the change, the RLS script above, `qa:smoke` and `qa:scenarios`. Docs to update when built: a new `docs/ACCOUNTS.md`,
  `ARCHITECTURE.md`, `tools/qa/README.md`, `CLAUDE.md` (Online play section) and the Field Manual.

## Open questions (for the owner)

1. Is the v1 progress list right, or are unlocks / achievements wanted?
2. Create the anonymous account silently on first launch, or only on first save / opt-in? Recommended: opt-in, like Share Stats.
3. Login providers for the upgrade step: email magic link, Google, Apple?
4. Display names now, or only when ranking arrives?

## Not verified

Written from the code and the installed client library only. The Supabase dashboard settings, the current CAPTCHA and rate-limit options, the
cost of anonymous users, and real Supabase behaviour from here (Presence has not been exercised either) were not checked: confirm them in the
Supabase docs before phase 0.
