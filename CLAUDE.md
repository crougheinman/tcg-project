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
`tools/qa/README.md` (the QA harness), `docs/REFACTOR_PLAN.md` (proposed phased refactor of the UI, store and docs; not started), `docs/GIT_CHECKS.md` (the docs gate on commits and pushes).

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
  damage through by itself (`useAutopilot` plays it), `useBoardHold.ts` is the phase-banner hold. **`Board.tsx` is the wiring (about 550
  lines), not the drawing:** `coachTip.ts` is the pure guided-mode tip (`coachTip(input)`), `ActionBar.tsx` the buttons and prompts in the
  middle (Go to Combat, Attack, Confirm Blocks, End Turn, the pick prompts), `Battlefield.tsx` one player's permanents (combat tags, cues,
  equipment), `PlayerDock.tsx` your hand and zone buttons, `BoardPrompts.tsx` the deck / graveyard viewer, cast options and Scry prompt,
  `GameMenus.tsx` the burger menu and abort confirm, `useAnnouncements.ts` the centre banner (log lines, "blocked!", autopilot notices;
  its effects run in a fixed order and the last notice wins, so keep `useAutopilot` inside it) and `useHasteTags.ts` the "Can Attack" tags.
  New board UI goes in one of those (or a new one), not back into `Board`. These tests are `*.node.test.ts`
  files and run in the node project (no jsdom needed); `__tests__/helpers/gameStates.ts` makes real and scrambled game states.
- **`src/net`**: lockstep PvP over Supabase; `keys.ts` picks and vets the env key. `transport.ts` is the seam under the wire (Supabase in production; `transport.memory.ts` for tests; `transport.local.ts`, dev only, for two tabs); `matchmaking.ts` (pure pairing and ready-room views), `queue.ts` (Find a match) and `room.ts` (the ready room) sit on it, and `match.ts` is the lockstep connection.
- **`src/cards`**: card data (`cards.ts`), decks (`decks.ts`), builder rules (`customDecks.ts`),
  keyword text (`keywords.ts`: the one place keyword rules are written for players).
- **`src/rulebook`**: the Field Manual's words (`content.ts`: chapters and pages as data) and its search / paging maths (`search.ts`); `src/ui/Rulebook.tsx` only lays them out.
- **`src/stats`**: match statistics for balancing (`docs/MATCH_STATS.md`): `tracker.ts` (pure: watches `(before, action, after)` and builds one record per finished match), `session.ts` (what the store drives), `send.ts` (Supabase insert + a small offline outbox), `validate.ts` (the database's limits), `contentHash.ts`, `prefs.ts` (the sharing switch). The table is `supabase/migrations/*match_stats.sql`.
- **`tools/qa`**: the QA harness (fuzz oracle, win-rate sim, browser match runner, scenarios, smoke).

## UI systems worth knowing

- **Framer owns card transforms.** Effects on cards use box-shadow, CSS individual `scale`/`translate`/`rotate`,
  WAAPI, filter, or SVG, never `transform` on the card. `AnimatePresence custom={...}` + `variants` +
  `exit="out"` for exits (the `exit` prop can't take a resolver in v11).
- **Phase banners** (`PhaseBanner.tsx`, `phaseInfo.ts`): 2.2 s banners (`PHASE_BANNER_MS`; the End phase, a pass-through, 1.4 s via
  `END_BANNER_MS` / `phaseBannerInfo(...).short`) with a 0.5 s gap (`PHASE_GAP_MS`), dark `.pb-dim` backdrop. They were 3 s with a 1.2 s gap, which
  chained to a 10 s hand-over at each turn change and 12-23 s after the player's own attack, all with the cards locked. While a banner is pending or showing, the board (`useBoardHold.ts`) renders the
  state from *before* the phase change (`hold`) and locks all cards (`cardsLocked`); both release when the
  banner leaves. A combat resolution is never held (`combatJustResolved`), and `BoardFx`, the block announce
  and `impactDelays` read the live game. AI waits `PHASE_PAUSE_MS` (banner + 0.6 s; `END_PAUSE_MS` after the End phase) after a phase change, so it never acts while the board is still
  holding the old state; keep it tied to the banner length if you retime the banners.
  **An empty block step gets no banner** (`blockStepIsEmpty` in `phaseInfo.ts`): when the defender has no creature that can block any
  attacker (none untapped, or every attacker flies and they have no flyer/reach) and no instant or flash card they can afford,
  `PhaseBanner` skips the "Block phase" banner (no dim, no lock; it releases the board at once unless an earlier banner is still
  up), the Board auto-resolves the block for a human defender (same helper), and the store skips the AI's `PHASE_PAUSE_MS`
  (`phasePauseMs`) so the damage lands in about half a second instead of waiting out a banner that never came.
  **Action buttons are inert while the board is held** (`act` in `Board.tsx`, dimmed via `.board.holding`): they are drawn from the held, pre-change state
  but dispatch against the live one, so a quick second tap on "Go to Combat" used to hit the same button again and skip the attack step
  (scenario S9 is the regression check).
  **Releasing the hold:** `Board` holds the pre-change state on every phase change and only `PhaseBanner`'s `onLock(false)` releases it.
  An empty block step shows no banner, so it must release the hold itself unless an earlier banner's own lock is still pending
  (`lockOn` ref). It used to check "previous banner's gap over" instead, and when the previous banner had left but its 1.2 s gap was
  still running nothing released the hold: the board stayed on the pre-attack state for 15 s (found by the smoke batch; regression
  test in `phaseBanner.test.tsx`). `useLockFailsafe` (`LOCK_FAILSAFE_MS` 40 s) releases a hold OR a lock that never lets go. Keep it
  well above ordinary chains: a turn change holds the board ~10 s and, after the player's own attack, the clash plus the block / End /
  enemy-Main banners chain to 12-23 s (measured over a smoke batch, with the old 3 s / 1.2 s timings), and after a combat resolves the board holds nothing but the cards
  stay locked, so a 15 s failsafe would cut those chains short.
- **Combat clash timing** (`firstStrike.ts`, `fxTiming.ts`): `combatHoldMs` delays the next banner until the
  clash is over (+1.3 s). Kills play impact → crack (0.3 s, `ShatterFx`) → pulverize (0.2 s) → gone; the dying
  card stays until then via `CardView` variants.
- **Skill cut-ins** (`CutIn.tsx`, `CastSpotlight.tsx`): a slanted band across the middle with the caster's face
  right of centre (so the floating spotlight card never covers it), speed lines, flash, dim backdrop. Kinds in
  `fxTiming.ts`: `CUTINS` (cast-time skills: Beast Blitz `blitz`, Grave Call `grave`, Thornwood Brute's Whipflash `whip`, Plague Priest's Rot `rot`, 2.4 s) and
  `TRIGGER_CUTINS` (spell triggers: Pyre Adept `pyre`, 1.8 s). `FLASH_CUTINS` (keyed by card id: Bulwark `flash`, 2.4 s) plays only for a Flash cast, i.e. `isFlashCast` in `rules.ts`: a flash
  creature cast outside `main1` (attack or block step); cast in the main phase it is an ordinary creature. Colours are CSS vars on `.blitz-ult.<kind>`.
  One band per kind at a time. To add one: art in `public/ui/`, entry in `CutIn.tsx` `ART`, a table entry, a
  colour block in `index.css`. `--cut-bg` can be a gradient.
- **First-strike cut-in** (`FS_CUTINS`, `fsSpotMs`, `fsIntroMs` in `fxTiming.ts`; `FirstStrikeFx`, `BoardFx.tsx`): when a first
  striker clashes with its blocker/attacker, the cinematic is "First Strike!" spotlight, then blackout and slashes. A first
  striker listed in `FS_CUTINS` (Kensei Duelist, kind `strike`, `strike-face.webp`) puts its cut-in band on that spotlight and
  holds it longer (`FS_CUTIN_SPOT_MS` 1.7 s vs `FS_SPOT_MS` 0.9 s); `combatHoldMs` / `combatImpactDelays` (`firstStrike.ts`) use the
  per-card `fsIntroMs`, so strikes and the next banner wait for it. Plays alongside the action, so online play is untouched. To add
  one: art in `public/ui/`, a `CutIn.tsx` `ART` entry, an `FS_CUTINS` entry, a colour block in `index.css`.
- **Iaijutsu blackout film** (`IaijutsuCinematic.tsx`, `cinematics.ts`, `.iai*` in `index.css`): Iaijutsu Strike cast on a Kensei Duelist (`isIaijutsuOnHana`; off under reduced motion) replaces the floating card with a 5 s full-screen film (`IAIJUTSU_MS`, constants in `fxTiming.ts`): fade to black, letterbox bars, film grain / scratches / flicker, the clip (`public/ui/iaijutsu.mp4`, 640x360, 3 s, poster `iaijutsu-poster.webp`) played ONCE after 450 ms by a `<video>` with no loop (it holds its last frame, so it never repeats like the GIF it came from), slow push-in, falling petals, vertical 居合 title, one diagonal cut of light, then the table returns. The store marks the spotlight `cinematic: 'iaijutsu'` and gives the cast a 5 s `charging` window vs AI / hotseat (the effect waits); online it plays alongside and never delays the action. `CastSpotlight` renders it outside `.cast-stage` (z 98, above banners) and keeps it out of the card/cut-in lists. Board prefetches the clip once when a deck holds the card (`warmIaijutsuClip`). Every `.iai*` keyframe is a share of `--iai-ms`, so changing `IAIJUTSU_MS` retimes it; the title characters are stacked blocks, not vertical writing mode (that overlapped).
- **Zone shows** (`zoneCues.ts`, `ZoneFx.tsx`, `.zfx*` in `index.css`, `BoardFx.tsx`): a card moved by a skill gets its own show, fired from the state diff (`zoneCues(before, after)`, pure and tested; it reads the new log lines so a sorcery cast from hand to graveyard is never read as a discard). **Discard** (Plague Priest's Rot, `DISCARD_FX_MS` 3 s): the discarded card drops in face up from its owner's side in a purple light, holds, then rots away (greys, blurs, rises, fades) with spores. **Raise** (Grave Necromancer's Grave Call, `RAISE_FX_MS` 3.4 s): a green bloom and beam come first, then the returned creature fades in out of the light (blurred and over-bright, settling into focus) under "Returned from the grave", then slips toward its owner's hand. They start after the cast's cut-in: online the cut-in plays alongside the action, so `cutInRemainingMs` waits out what is left of the `rot` / `grave` spotlight (spotlights carry `at`, set by `pushSpotlight`); vs AI the store already waited, so it starts at once. Plays alongside the action, never delays it. z 70, click-through; reduced motion drops the travel, blur and motes. Every `.zfx*` keyframe is a share of `--zfx-ms`; note the per-segment easing (a strong ease-out on the whole animation front-loaded the fade and the card vanished early).
- **Moment cut-ins** (`momentCues.ts`, `BoardFx.tsx`): creatures whose signature *moment* cuts in without delaying the action: Iron Shogun's The Charge (`charge`, when declared as an attacker), Storm Drake's Thunder (`thunder`, when it enters), Rotting Hulk's Last breath (`breath`, when it dies). `momentCues(before, after)` is a pure diff of two game states (unit-tested), table `MOMENT_CUTINS`; `BoardFx` pushes the spotlight, so it plays alongside the action in PvP too. The Charge is parked until the block-step phase banner has left (`locked` from `Board`, failsafe `PARKED_CUE_FAILSAFE_MS`). Note: `src/ui/__tests__` runs in the jsdom project, which needs `jsdom` installed.
- **Pyre Adept fist** (`BoardFx.tsx` `punchTo` / `impactShake`, `Projectile.tsx` kind `fist`, `ImpactFx.tsx` `big`, `.fire-fist` in `index.css`, `FIST_TRAVEL_MS` / `PUNCH_MS` in `fxTiming.ts`): the spell trigger charges (`TRIGGER_CHARGE_MS`), the adept card jabs toward the target, a flaming fist accelerates in and knocks the target back, then a big impact (more rings and rays, bigger burst) and a decaying board jolt play. Life loss is applied on landing (`flushDamage` waits `TRIGGER_CHARGE_MS + FIST_TRAVEL_MS`). Visual only; online play is untouched.
- **Zombie rise** (`CardView.tsx` `rising`, `.card.arena.rising` / `zombie-rise` in `index.css`): a Zombie token on the battlefield (Grave Necromancer's trigger, Raise Horde, Rotting Hulk's last breath) does not slam down; it claws up out of the ground: the card is revealed from its base upward behind a soil mound, wobbles, soil clods spray, and its P/T shield pops in last. Pure CSS per card with its own `--rise-delay` (250-580 ms, from the iid), so tokens raised together rise independently and nothing in the game or the telegraphs waits on it. `isRising(iid, seed)` is true for the first 2.5 s after a token is first drawn (table resets with each new game), so re-renders and hotseat flips never replay it. Reduced motion collapses it through the global rule.
- **Beast Blitz** (engine + store): Kunoichi's static gives `BLITZ_BEASTS` (+1/+1: Swift Lancer, Sky Talon, Stoneback
  Cub, Wolf, Thornwood Brute, Dread Maw). `blitzCue(player, card)` decides when it *announces* (log line,
  spotlight, cut-in): only when Kunoichi and a beast meet, whichever arrives second, or Call Wolves makes wolves
  beside her. Kunoichi alone is a plain 2/1. Empowered beasts wear `Lightning.tsx` (yellow bolts revolving around
  the card).
- **Home duellists** (`MainMenu.tsx` `useDuelists`, `.vs-side` in `index.css`): the two slabs behind the menu show random creatures from the eight decks, each swapped every 9 s (left first, right half a cycle later, never the same card on both sides). The corner tag shows the card name and its deck, and re-fades with the art. The art fades in, then drifts sideways (`vs-drift`, 18 s, opposite directions; the 1.3 zoom leaves room to travel). Reduced motion keeps the swap, drops the drift. Art comes from `def.art`, so it follows card-art replacements automatically.
- **Drag to attack** (`Board.tsx`, `CardView.tsx`): in your Main phase, dragging an untapped, non-summoning-sick
  creature onto the enemy zone (`.player-zone.opp`) advances to combat with it pre-picked (`autoAttack` ref).
  Other creatures are not draggable. Works for mouse and touch (framer sets `touch-action: none`).

- **Field Manual** (what was the plain "Rulebook"; `src/ui/Rulebook.tsx`, `src/rulebook/`, `.fm*` in `index.css`): an overlay book with six chapters (Basics, Combat, Keywords, Abilities, Spells and Zones, Using the Board; 26 pages, 8 with a figure) shown as rotated side tabs (`writing-mode: vertical-rl`, one colour each), prev / next paging across chapters (buttons with the neighbour page's title, arrow keys, swipe), and a header search (`/` focuses it; every term must match as a word prefix; title > tags > body; a few synonyms; results show a snippet and opening one lights the words with `<mark>`). Wide screens show a two-page spread: the page on the left, this chapter's page list on the right; under 860px it is one page with the list as a strip above it. The words are DATA in `content.ts` (`CHAPTERS`, `PAGES` of `p` / `list` / `note` / `keywords` blocks); a `keywords` block reads `KEYWORD_INFO`, so keyword rules are still written once. **To document a new rule, add a page or block there**: `rulebook.test.ts` fails when a keyword is on no page, when a card field (`cycling`, `ninjutsu`, `ward`, `landTrigger`...) or an `Effect` type has no word in the manual (the `EFFECT_TERMS` table is a `Record<Effect['type'], ...>`, so a new effect type fails the build until it is decided). The book renders through a portal on `<body>` (opened from the game's top bar it used to sit under the phase banners and the Activity panel, because the board is its own stacking context), refocuses itself when a search result unmounts (or the arrow keys and Esc stop working), and Esc first backs out of an active search, then closes. `<Rulebook page="ninjutsu">` opens at a page (the "?" links use it). The user-facing name is "Field Manual" (home menu, game menu, tooltips); the component and file keep the name `Rulebook`. **Figures** (`src/ui/ManualFigures.tsx`, `figure` blocks in `content.ts`, `.fg*` in `index.css`): eight, typed as `FigureId`; seven are live diagrams built from `CARDS` (art, names and numbers are read from card data, so a rebalance or new art updates the manual by itself: turn flow, block, damage, two-step, Beast Blitz, equipment, ninjutsu) and `board` is an annotated screenshot generated by `node tools/qa/manual-shots.cjs` (writes `public/manual/board-wide.webp` / `board-narrow.webp` and `src/rulebook/boardShot.ts`, the callout positions measured from the live DOM; rerun it when the board layout changes). On a wide window a page's diagrams sit on the right-hand page (with the chapter's page list as a strip above them; the board screenshot stays in the text because it needs the width); on a narrow one a figure follows the page's first block. **"?" links** (`HelpLink.tsx`, ids typed as `HelpPageId` in `content.ts`, `HELP_PAGES` checked by a test): the Ninjutsu, Scry, Loot, sacrifice, Cycle, Equip and Ability prompts and the Scry / cast-options modals carry a small "?" that opens the manual at the matching page (`Board.tsx` `openHelp`, cleared when the book closes so the game menu's "Field Manual" still opens at page 1). They only open the book, so they are safe at any time, online play included.
- **Codex detail view** (`CardGallery.tsx`, `.gallery-detail` in `index.css`): the whole modal is the card. The art
  (`.gallery-detail-art`, `object-fit: cover`) fills it edge to edge and name / type / cost / P/T / rules / flavor sit in a
  frosted translucent panel (`.gallery-detail-info`) at the bottom. Phone width uses a shorter box and a compact panel so
  landscape art (Dread Maw) keeps its face visible. Grid cards and the deck builder still use `CardFace`.
  **3D tilt** (`useTilt.ts`): the card (`.gallery-detail`, inside `.gallery-stage` which holds the perspective) rotates toward the
  pointer (mouse/pen/finger drag, up to 14deg) or the phone's gyroscope (`deviceorientation`, relative to how the phone is held when
  the card opens; iOS needs `requestGyro()` called from the opening tap). A rAF loop eases and writes CSS vars (`--rx/--ry`
  degrees, `--px/--py` -1..1, `--gx/--gy` glare) so there are no React re-renders; the art counter-slides, the info panel slides
  with the tilt, and a soft-light sheen follows the light. Off under `prefers-reduced-motion`. Gyro needs a secure context (https/localhost).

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
  with the same code otherwise; keep every deck between about 45% and 58%. Last measured range 45.2%-54.1% (N=80; 44.4%-54.0% at N=120; after the equipment cards; the closest to the floor is Skyward, which was already at 45.0% before them and sits just under it at N=120, the closest to the ceiling Gravetide / Ironblossom).
- **The browser harness knows about the board hold** (`tools/qa/ui-match.cjs`): the human waits for `.board.cards-locked` / `.phase-banner`
  to clear before acting (the board ignores clicks while a banner is up), the DOM-vs-state checks (HUD, acting ring, tapped, ATK tags,
  phase bar...) are skipped while the board is held (it deliberately draws the pre-change state for a banner plus a gap, longer than the
  checks' tolerances), clicks freeze the target's infinite animations first (a creature that can attack bobs forever, and Playwright
  refuses to click an element that is "not stable"), and `LOCK_STUCK` flags a hold over 36 s. Each result carries `maxHeldMs` and `longHolds`.
- **Do not edit `src/` while a browser batch runs** (hot reload disturbs the matches). If every match "crashes"
  in 0 seconds, the dev server is down. One lone anomaly under load (`HUD_LIFE`, a missed tap) is usually a
  load flake: replay the same pairing a few times and compare with the code without your change before acting.
- Verify UI changes in a real browser at desktop, portrait phone (390 wide), small phone (320x568) and
  landscape phone; screenshots count as evidence, a guess does not.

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

- Not done: keyword badges on board cards; the full 56-match browser pass has not been run since the mechanics phases.

## Change log

In `docs/CHANGELOG.md` (newest first). Every commit adds an entry there; this file is edited only when something it describes changes.

## Keeping this file current

Whenever you change commands, tooling, rules, card art conventions, deployment/env handling,
workflow rules or known issues, edit the matching section here in the same commit (mechanics go in `docs/MECHANICS.md`, the
log in `docs/CHANGELOG.md`). When you fix a known
issue, delete it from "Known issues". When the owner states a new standing instruction, add it to
"Workflow rules from the owner". If a change touches nothing described here, say so in your summary instead
of making an empty edit. (The changelog entry is never optional.)
