# CLAUDE.md

Guidance for Claude Code (and anyone else) working in this repo. **Keep this file current: a change that touches anything
described here (commands, rules, tooling, conventions, known issues) must update it in the same commit.** Every commit also adds an
entry to `docs/CHANGELOG.md`. See "Keeping this file current" at the bottom.

## What this is

**Entity Duel (Arcanum TCG)**: a small Magic-inspired card game. React + Vite + TypeScript, a pure
deterministic engine, an in-browser heuristic AI, online PvP over Supabase Realtime (lockstep), Zustand
for UI state, Capacitor for mobile. Hosted on Vercel. CI (`.github/workflows/ci.yml`) runs tsc, tests and build on PRs and pushes. Deeper docs: `docs/card-art.md` (card art style guide and prompts), `README.md` (setup),
`ARCHITECTURE.md` (how it works and why, with a "what changed and what it found" log), `docs/LORE.md` (the world,
the 8 decks, card flavour), `docs/MECHANICS_PLAN.md` (the mechanics roadmap: Phases 0-3 done; Phase 4 is built in parts, 4a-4i done; Equipment has two printed cards),
`tools/qa/README.md` (the QA harness), `docs/REFACTOR_PLAN.md` (the phased refactor of the UI, store and docs; Phases 0-6 done), `docs/UI_SYSTEMS.md` (banners and the board hold, cut-ins, zone shows, Field Manual, Codex view), `docs/GIT_CHECKS.md` (the docs gate on commits and pushes), `docs/ACCOUNTS_PLAN.md` (proposed, not built: anonymous sign-in then accounts, saved progress, later ranking).

## Commands

```bash
npm run dev           # http://localhost:5173 (the browser QA tools play against this; it can die between shell calls, check it)
npm test              # vitest: `engine` project on node (engine, ai, cards, net, audio, rulebook, stats), `ui` project on jsdom (all other unit tests; `src/ui/**/*.node.test.ts` run in the node project)
npm run lint          # eslint, ZERO warnings allowed
npx tsc --noEmit      # type-check (the build also runs it)
npm run build         # tsc + vite build into dist/
npm run qa:fuzz       # engine fuzz vs an independent oracle (SEEDS=100 for the full ~22,000-game pass; default 12)
N=80 npm run qa:winrate   # AI-vs-AI deck win rates (balance); use N>=40, margin ~ +/-4 points at 80
npm run qa:scenarios  # real-browser scenarios (needs dev server + Playwright)
npm run qa:smoke      # 8 real matches, every deck twice (needs dev server + Playwright)
npm run test:tools    # tests for tools/check-docs.mjs (node's built-in runner)
npm run check:docs -- origin/main..HEAD   # the docs gate over a range (see docs/GIT_CHECKS.md)
node tools/qa/manual-shots.cjs   # regenerate the Field Manual's board screenshots (dev server + Playwright + Pillow)
npm i --no-save @electric-sql/pglite && node tools/qa/stats-sql.cjs   # run the match_stats migration in a real Postgres and check who may read / write (no Supabase needed)
node tools/qa/online-match.cjs   # two real tabs: Find a match -> ready -> countdown -> an online match, through the dev-only local realtime (dev server + Playwright)
```

With a `.env.local` holding Supabase keys, `src/net/__tests__/queue.test.ts` and `room.test.ts` fail to load on Node 20 ("without native WebSocket support"): the real client gets created. CI has no `.env.local` and passes; rename the file while running `npm test` locally.

Local environment gaps (not bugs): `jsdom` / `@testing-library/react` are not installed in some checkouts, so the
`ui` vitest project and store tests that need a DOM do not run there, and `tsc` reports 2
`@testing-library/react` import errors. Run `npm install` to get them. Preview config: `.claude/launch.json`
(`tcg-dev`, port 5190).

Before calling any change done: `npm run lint`, `npx tsc --noEmit`, `npm test`, and the QA run that fits
the change (below). Playwright is not a project dependency; it must exist where the browser tools run.

## Architecture in one screen

- **`src/engine`**: the rules. `applyAction(state, action)` is a pure, validated reducer; `rules.ts` holds
  `actorOf` (who may act now), `legalActions`, `validateAction`, combat helpers (`strikesIn`, `splitDamage`,
  `duel`, `blockError`/`canBlock`); `state.ts` builds games (`createInitialState(..., { mulligan })`). `reducer.ts` is only the `applyAction`
  switch; what an action does lives by domain: `zones.ts` (moving cards, paying mana, tokens), `effects.ts` (`applyEffect`, the one switch
  over `Effect`, plus landfall / bonus / sacrifice), `deaths.ts` (deaths, dies triggers, Undying, static abilities, the life check),
  `combat.ts` (combat damage, end step, turn start, attack triggers). They import one way (zones <- effects <- deaths <- combat <- reducer), with no cycle.
- **`src/ai`**: ranks `legalActions`; judges blocks with `duel`; never invents moves.
- **`src/store/gameStore.ts`**: the only place with side effects (timers, net, storage). What it decides about TIME is pure and lives in
  `src/store/telegraph.ts` (`telegraphFor`: does a cast telegraph, `spotlightFor`: which card floats, `phasePauseMs`: how long the AI waits),
  with its numbers in `src/ui/fxTiming.ts`; the store only owns the timers and applies those answers.
- **`src/ui`**: `Board.tsx` and friends; `BoardFx` is a read-only visual layer: `fxCues.ts` is the ONE pure diff of two game states into an `FxPlan` (what to show and when, every delay already worked out; it calls `momentCues` / `zoneCues` / `triggerCues`; tested against a copy of the old inline diff over whole games), and `BoardFx` only finds the elements, starts the animations and owns the timers, so a new effect is a field in `FxPlan` plus a test, not another branch in the effect; pure helpers
  (`blockSelection`, `combatTally`, `phaseInfo`, `resultStats`) are unit-tested in the jsdom project. **The board asks the engine and
  keeps no rules of its own:** `playOptions.ts` turns `legalActions` into card-id sets (what is playable / cyclable / ...);
  `interaction.ts` is the one pure state machine for what the player is in the middle of (a spell waiting for its target, cycle /
  ability / equip / ninjutsu picks, attackers chosen, blocks planned): `step(state, event, ctx)` returns the next state plus effects
  (send an action, show a notice, shake a card) that the board performs through `useInteraction`. A new board mode is a new `Mode`
  in `interaction.ts` with a test, never another `useState` in `Board`. `autopilot.ts` says when the board skips a combat or lets
  damage through by itself (`useAutopilot` plays it), `useBoardHold.ts` is the phase-banner hold. **`Board.tsx` is the wiring (about 460
  lines), not the drawing:** `coachTip.ts` is the pure guided-mode tip (`coachTip(input)`), `ActionBar.tsx` the buttons and prompts in the
  middle (Go to Combat, Attack, Confirm Blocks, End Turn, the pick prompts), `Battlefield.tsx` one player's permanents (combat tags, cues,
  equipment), `PlayerDock.tsx` your hand and zone buttons, `BoardPrompts.tsx` the deck / graveyard viewer, cast options and Scry prompt,
  `GameMenus.tsx` the burger menu and abort confirm, `useAnnouncements.ts` the centre banner (log lines, "blocked!", autopilot notices;
  its effects run in a fixed order and the last notice wins, so keep `useAutopilot` inside it) and `useHasteTags.ts` the "Can Attack" tags, `useBoardDrag.ts` drag-to-play and drag-to-attack, `useDenyTired.ts` the tired-creature
  shake and tear, and `boardFlags.ts` the pure yes / no flags behind the buttons and hints (`canAnyAttack`, `instantInHand`, `noMovesLeft`...; tested against a copy of the old inline logic).
  New board UI goes in one of those (or a new one), not back into `Board`. These tests are `*.node.test.ts`
  files and run in the node project (no jsdom needed); `__tests__/helpers/gameStates.ts` makes real and scrambled game states.
- **`src/net`**: lockstep PvP over Supabase; `keys.ts` picks and vets the env key. `transport.ts` is the seam under the wire (Supabase in production; `transport.memory.ts` for tests; `transport.local.ts`, dev only, for two tabs); `matchmaking.ts` (pure pairing and ready-room views), `queue.ts` (Find a match) and `room.ts` (the ready room) sit on it, and `match.ts` is the lockstep connection.
- **`src/cards`**: card data (`cards.ts`), decks (`decks.ts`), builder rules (`customDecks.ts`),
  keyword text (`keywords.ts`: the one place keyword rules are written for players).
- **`src/rulebook`**: the Field Manual's words (`content.ts`: chapters and pages as data) and its search / paging maths (`search.ts`); `src/ui/Rulebook.tsx` only lays them out.
- **`src/stats`**: match statistics for balancing (`docs/MATCH_STATS.md`): `tracker.ts` (pure: watches `(before, action, after)` and builds one record per finished match), `session.ts` (what the store drives), `send.ts` (Supabase insert + a small offline outbox), `validate.ts` (the database's limits), `contentHash.ts`, `prefs.ts` (the sharing switch). The table is `supabase/migrations/*match_stats.sql`.
- **`tools/qa`**: the QA harness (fuzz oracle, win-rate sim, browser match runner, scenarios, smoke).

## UI systems worth knowing

The full write-up (phase banners and the board hold, cut-ins, zone shows, Beast Blitz, drag to attack, the Field Manual, the Codex detail
view, home duellists) is in **`docs/UI_SYSTEMS.md`**: read it before touching `Board`, `BoardFx`, `PhaseBanner` or the fx timing. Three
rules from it that bite most often:

- **Framer owns card transforms.** Effects on cards use box-shadow, CSS individual `scale` / `translate` / `rotate`, WAAPI, filter or SVG,
  never `transform` on the card.
- **The board draws the HELD (pre-banner) state but dispatches against the live one:** action buttons are inert while held (`act` in
  `Board.tsx`), and `PhaseBanner`'s `onLock(false)` is what releases the hold (`useLockFailsafe` is the backstop).
- **Fx overlays render outside `.board`** (it gets a CSS transform during shakes, which would break `position: fixed` fx).

## Preview / testing quirks

- The preview tab can throttle and serve stale screenshots; to inspect a transient effect, clone the DOM and
  pause `document.getAnimations()`.
- A full reload loses the game. Start via Play vs AI → a deck → Keep hand; find the live store by importing each
  `gameStore` URL from `performance.getEntriesByType('resource')` and picking the one with `getState().game`
  (HMR leaves several instances). Seed with `useGame.setState({ game: structuredClone(...) })`.
- Mana = number of untapped lands. Aura (`blitz` flag) only recomputes after an engine action.

## Rules that must not be broken

1. **Determinism.** All rules live in `applyAction`. No `Math.random` or clocks in the engine (use the game's
   own rng, `s.rngState`); ESLint enforces it in `src/engine` and `src/ai` (`Math.random`, `Date`, `performance`, `crypto` randomness are errors there). Online play replays the action log on both clients; any non-determinism desyncs.
2. **One actor at a time.** `actorOf(state)` is the single source of "who acts". Never re-inline it. The
   mulligan phase, pending triggers and the block step (defender acts) all go through it.
3. **A choice needs a `pending` state** (see `resolveTrigger`); no engine rule waits on the UI.
4. **Online play never delays an action.** Visual lead-ins (cast spotlight, banners) play *alongside* the
   action in PvP; the AI-pause and telegraph delays are vs AI / hotseat only.
5. **1:1 blocking.** Menace / gang blocks are out of scope (they break the block planner).
6. **Tokens** never go to the graveyard (they still trigger dies effects), and neither does an unearthed creature (it is exiled). Dead creatures drop all buffs (Undying then gives the returned creature its own +1/+1 counter).
7. **The card registry changes in one place.** Nothing writes to `CARDS` at runtime. A test that needs a card of its own uses `registerCard` /
   `unregisterCard` / `patchCard` from `src/cards/cards.ts` (`patchCard` returns the function that undoes it; a test card can never take a shipped
   card's id); ESLint forbids writing to `CARDS` anywhere else (the fuzz oracle's keyword sprinkling is the one exception).
8. **Cards are data.** New mechanics go in `types.ts` (`Effect`, `CardDef`, `Keyword`) and the engine, with the
   player-facing text in `cards/keywords.ts`. Card data constraints are enforced by tests (e.g. what a dies
   trigger may need, flashback only on untargeted spells, deck copy limit `MAX_COPIES` = 6).
9. **Seat colours:** cyan (`--me`) is the local player, red (`--foe`) is the enemy, everywhere.

## Testing and QA: what to run when

- **Every change:** lint, tsc, `npm test`. New behaviour gets a test that you have seen fail without the
  change (mutation-style: break the code, watch the test fail, restore). Rule changes also get a check in the
  independent fuzz oracle (`tools/qa/engine-fuzz.ts`, written from the rules text, not the engine's helpers).
- **Golden trace** (`src/engine/__tests__/golden.test.ts`, data in `golden/trace.json`): 224 seeded AI-vs-AI games (every ordered deck pairing x 4 seeds) reduced to a fingerprint each (every action plus the full state every 8 steps and at the end). A pure refactor of the engine, AI, cards or decks must leave it green. A change that is meant to alter play (a rule, a card stat, a deck list, an AI tweak) fails it by design: regenerate with `UPDATE_GOLDEN=1 npx vitest run --project engine src/engine/__tests__/golden.test.ts` and say why in the commit. It runs in about 5 s.
- **Small changes** (a card, text, one UI piece): add `npm run qa:smoke` (8 matches, ~4-5 min). The owner asked
  for this. **Do not run the full 56-match browser pass unless asked** (it takes 15+ minutes).
- **Rules / combat / store / whole-layout changes:** also `SEEDS=100 npm run qa:fuzz` and `npm run qa:scenarios`.
- **Balance-affecting changes** (card stats, keywords, deck lists): `N=80 npm run qa:winrate` before and after
  with the same code otherwise; keep every deck between about 45% and 58%. Last measured range 45.4%-54.2% (N=600, the project's own seeds; 46.1%-56.0% over a second seed set; after the Pyromancer / Skyward retune; the closest to the floor is Emberwood at 45.4%, the closest to the ceiling Gravetide / Ironblossom / Wildwood at 53-56%). Use N=600 (about 4 minutes) for anything you act on: N=80 has a margin of about 4 points, which is how Pyromancer sat at 43% for several phases while the notes said 45%+.
- **The browser harness knows about the board hold** (`tools/qa/ui-match.cjs`): the human waits for `.board.cards-locked` / `.phase-banner`
  to clear before acting (the board ignores clicks while a banner is up), the DOM-vs-state checks (HUD, acting ring, tapped, ATK tags,
  phase bar...) are skipped while the board is held (it deliberately draws the pre-change state for a banner plus a gap, longer than the
  checks' tolerances), clicks freeze the target's infinite animations first (a creature that can attack bobs forever, and Playwright
  refuses to click an element that is "not stable"), and `LOCK_STUCK` flags a hold over 36 s. Each result carries `maxHeldMs` and `longHolds`.
- **Do not edit `src/` while a browser batch runs** (hot reload disturbs the matches). If every match "crashes"
  in 0 seconds, the dev server is down. One lone anomaly under load (`HUD_LIFE`, a missed tap) is usually a
  load flake: replay the same pairing a few times and compare with the code without your change before acting.
- Verify UI changes in a real browser at desktop, portrait phone (390 wide), small phone (320x568) and
  landscape phone; screenshots count as evidence, a guess does not. The match runner plays all four (`node tools/qa/ui-match.cjs --viewport desktop|phone|landscape|small`; `qa:smoke` itself only does desktop and phone). On short screens the action row must not cover your creatures (the runner's `ACTIONBAR_OVER_CARD` audit checks it); the landscape and 320x568 CSS lives in `src/styles/board-hud.css` and the landscape equipment size in `cast-and-banners.css`.

## Mechanics

The full catalogue (keywords, effects, triggers, statics, activated abilities, choices, cast options, graveyard play, Ninjutsu, and the
card that prints each) lives in `docs/MECHANICS.md`; read it before touching `types.ts` or the engine. The roadmap and the reasons behind each
mechanic are in `docs/MECHANICS_PLAN.md`. Cards are data: a new mechanic goes in `types.ts` and the engine with its player text in
`cards/keywords.ts`, and gets a line in `docs/MECHANICS.md`.

## Online play (Supabase) and deployment

- Env vars (Vercel: mark both **Config**, not Secret, then **redeploy**; `VITE_` values are baked in at build):
  `VITE_SUPABASE_URL` (the plain project address; a pasted `/rest/v1` is stripped) and
  `VITE_SUPABASE_PUBLISHABLE_KEY` (legacy `VITE_SUPABASE_ANON_KEY` still read as a fallback).
- A secret / `service_role` key in any `VITE_` variable **fails the build** (`vite.config.ts`) and is refused at
  runtime (`src/net/keys.ts`). Never put one there.
- Saved online matches from before the mulligan change cannot be replayed (the restore path reports it).
- **Find a match and the ready room** (`src/net/{transport,matchmaking,queue,room}.ts`, `src/ui/{Lobby,MatchmakingViews}.tsx`, `.qm-*` in `index.css`): Online PvP offers **Find a match** (a queue with a live "N searching" count) and Host / Join by code; both lead to one ready room where each player sees the other's status, presses **Ready**, and a 3 s countdown starts the game. No tables or functions: Realtime Presence and broadcast only. The queue channel `queue:v1` holds one presence entry per searcher; every client orders the list the same way (`pairUp`), the first of a pair invites, the second accepts, and the accept is the commit (both leave the queue). The seat (A or B) is RANDOM per matched game, not "the inviter", so being on the play is not tied to who clicked first. The room channel is `match:<room>` (8 characters for a matched room, 4 for a friend's) and the SAME channel then carries the lockstep match, so `makeConnection` takes over the joined channel; presence stays tracked until the connection closes it (removing it at the start let the other player read "opponent left" before the start message arrived). Seat A picks the seed and sends `init` three times; seat B starts on receiving it. Matched rooms time out (30 s to press Ready, 8 s for the other player to arrive; the ready player is put back in the queue, the slow one sent to the menu); friends' rooms do not. Rules that were bugs once: offers in the queue are sticky and an accept is honoured for any offer made (otherwise players got stranded when committed players left the list); a player with an invite out answers only the person they invited. **Everything is tested against the in-memory transport** (`src/net/__tests__/{matchmaking,queue,room}.test.ts`, `src/ui/__tests__/matchmaking.test.tsx`) and was driven across real browser tabs through the dev-only local transport (`localStorage.setItem('rt','local')` in each tab; `import.meta.env.DEV` only); real Supabase Presence has NOT been exercised from here. A new realtime feature must go through `getTransport()`, never `supabase.channel` directly. The online button is enabled when `onlineAvailable()` (Supabase configured, or the local transport on).
- **Match statistics** (`src/stats`, `docs/MATCH_STATS.md`): every finished match (vs AI, hotseat, online) sends ONE anonymous row to Supabase `match_stats` (decks, winner, why it ended, turns, who was on the play, per-card `cast` / `seen` / `died`, life curve, a `content_hash` of all card numbers and deck lists so balance eras never mix). **The table must exist**: run `supabase/migrations/20261126000000_match_stats.sql` once in the Supabase SQL editor; until then records wait in the browser's outbox and nothing breaks. The store feeds the tracker from every place an action is applied (`stats.step` next to each `sfx(...)`: local, AI, peer and the rejoin replay), so a new apply path MUST call it too. It is read-only on game states (it never touches the engine, and a failure is swallowed: statistics must never disturb a game), fire-and-forget, and off when the player switches **Share Stats** off in the game menu. Both online players' browsers send the same `match_key` (`pvp-<room>-<seed>`); the database keeps one row (23505 counts as sent). The public key may only INSERT (columns the game supplies; no read, update, delete, `id` or `created_at`); `validate.ts` and the migration carry the same limits and a test compares them, and the record's keys must equal the migration's grant list. Games from a scripted browser are flagged `automated`. To change what is recorded: new migration file (never edit one that has run), bump `STATS_SCHEMA_VERSION`, update the tracker, validator and tests.

## Card art

Art auto-wires to `public/cards/<id>.png`. To replace art: crop to the interior (no frames, parchment or
captions), size it for its use (landscape 4:3 art window in the hover preview, portrait board cards use
`object-fit: cover`), export **WebP** (about 400-480 px, target under 45 KB), delete the old PNG, set
`art: '/cards/<id>.webp'` on the card in `cards.ts`, and check it in the game at desktop and phone.
Replaced so far: insight, kunoichi, swift_lancer, pyre_adept, grave_necromancer, ember_sprite, stoneback_cub,
sky_talon, thornwood_brute, granite_sentinel, storm_drake, dread_maw, soothe, pyroblast, ancient_treant, call_wolves, overgrowth, bulwark, zombie_token, shambling_ghoul, plague_priest,
rotting_hulk, carrion_colossus, raise_horde, wolf_token, ronin_blade, kensei_duelist, iron_shogun, iaijutsu_strike,
warding_stance, scorch, ashigaru, cinderbolt, shuriken_volley, topple, take_counter, grasp_from_grave, soul_siphon, wild_growth, aether_well, withering_touch, windrush, war_drums, grave_toll, ronins_katana, clan_banner (every card now has new art).
The design guide (house style, shared prompt line, composition rules, and a prompt per card) is `docs/card-art.md`: use it when
asking for new art, and add a prompt there for any card whose art is replaced.
Effect art (cut-in faces) lives in `public/ui/` (`blitz-face.webp`, `grave-grin.webp`, `pyre-glare.webp`, `whip-face.webp`, `flash-guard.webp`, `rot-face.webp`, `charge-face.webp`, `thunder-face.webp`, `breath-face.webp`, `strike-face.webp`). The Iaijutsu film's clip and poster are `iaijutsu.mp4` / `iaijutsu-poster.webp` there too.

## Workflow rules from the owner

- **Update this file when a change touches something it describes** (see below), and **add an entry to `docs/CHANGELOG.md` with
  every commit.**
- **Docs gate: every commit must add to `docs/CHANGELOG.md`** (merge commits excepted). Enforced by the `.githooks/pre-commit` and
  `pre-push` hooks (switched on by `npm install` via `prepare`; `npm run hooks` by hand) and by the `docs` job in CI, which has no
  bypass. Details, bypass and setup: `docs/GIT_CHECKS.md`. Commit by concern still applies, but each concern's commit carries its own
  changelog entry (no separate art-only or code-only commits).
- **Never open a pull request unless asked.** When one is opened, assign it to `crougheinman`.
- Commit and push only when asked. "push to main" = commit pending work, then `git push origin HEAD:main`.
- **Push to `main` only when the owner says so** ("push to main"); otherwise commit and push to the working
  branch. Pushes are normal pushes, never forced; if `main` has moved, merge it in, resolve conflicts, re-run
  the checks, then push. The owner also commits to `main` directly, so always `git fetch` first.
- Commit by concern, with a message that says what and why. **Never credit Claude** in commits or PR bodies (no
  `Co-Authored-By`, no "Generated with Claude Code"): the user is the sole contributor. Never put a model name
  in code, comments or docs.
- **Commits are authored and committed as the owner, never as Claude.** Before the first commit of a session run
  `git config user.name` / `user.email`; if they show anything other than `Greg Peters` / `gregorypeteryanoc.gpy@gmail.com` (the
  identity of the owner's own earlier commits; a fresh cloud checkout defaults to `Claude <noreply@anthropic.com>`), set them for
  this repo (`git config user.name "Greg Peters"`, `git config user.email "gregorypeteryanoc.gpy@gmail.com"`; never `--global`) and
  check `git log -1 --format='%an <%ae> | %cn'` after committing. Commits made before this rule (122 of them, up to `7fdbfbb`) are
  authored as Claude and stay that way: fixing them means rewriting pushed history, which needs the owner's explicit say-so.
- Update the relevant docs in the same change: `ARCHITECTURE.md` (design + findings), `docs/LORE.md` (card text and
  flavour), `docs/MECHANICS_PLAN.md` (status), `tools/qa/README.md` (tooling), the in-game Field Manual
  (`src/rulebook/content.ts`) for player-facing rules, and this file.
- Report honestly: say what was and was not run, and call out anything unreproduced or unverified.

## Known issues

- Not done: keyword badges on board cards. The full 56-match browser pass has been run three times (on `4a0e250`, on the refactored, retuned `7cd96a0` and on `4a4daf3`: 56/56 finished each time, no flag was a game bug, and the last was fully clean; desktop and portrait phone only, see `docs/CHANGELOG.md`).

## Change log

In `docs/CHANGELOG.md` (newest first). Every commit adds an entry there; this file is edited only when something it describes changes.

## Keeping this file current

Whenever you change commands, tooling, rules, card art conventions, deployment/env handling,
workflow rules or known issues, edit the matching section here in the same commit (mechanics go in `docs/MECHANICS.md`, the
log in `docs/CHANGELOG.md`). When you fix a known
issue, delete it from "Known issues". When the owner states a new standing instruction, add it to
"Workflow rules from the owner". If a change touches nothing described here, say so in your summary instead
of making an empty edit. (The changelog entry is never optional.)
