# Refactoring plan

Status: Phases 0-5 done (see their notes below; Phase 5 was done in part, and what was left out is listed in its note). Written after a read-only survey (file sizes, hook counts, layering, bundle
output, and `Board.tsx` read section by section through its comments; not every file was read in full).

## Principles

- **Strangler style, one seam per commit, behaviour frozen.** No big-bang rewrite.
- **Every phase is gated by the safety net that already exists:** `npm test`, `SEEDS=100 npm run qa:fuzz`,
  `npm run qa:scenarios` (40/40), `npm run qa:smoke`, plus real-browser checks at desktop, 390 px, 320x568 and landscape.
- **Reuse the differential-trace trick from Phase 4d** (a 56,000-step old-versus-new engine trace came out identical).
  Online replay must stay byte-identical, so any engine move needs it.
- **Follow the pattern that already works:** pure state-diff helpers (`momentCues`, `zoneCues`, `triggerCues`) that
  the UI only plays.

## What the survey found

Healthy, leave alone: the engine is pure and deterministic (259 tests, an independent fuzz oracle, a win-rate sim).

Pain, in order of cost:

1. **`src/ui/Board.tsx` is 1,595 lines in one component** (about 18 effects, 14 refs). It mixes banner-hold timing, a
   target-picking state machine (cast, cycle, ability, equip, unearth, loot, ninjutsu, block plan), auto-skip and
   auto-resolve rules, log announcements and rendering. Each Phase 4 mechanic added another ad-hoc mode.
2. **Rules logic is duplicated in the UI.** `Board` has its own `canPlay`, cycle, ability, equip and unearth checks
   next to the engine's `legalActions` / `validateAction`. Auto-skipping combat and auto-resolving an empty block step
   also live in `Board` effects instead of the engine or store. `castCost` and `activateError` already show the right
   direction.
3. **`src/ui/BoardFx.tsx` is 1,001 lines.** Its spell-trigger loop is still inline instead of a pure cue function.
4. **`src/styles/index.css` is 3,011 lines in one file.** A mis-split patch once left a block unterminated.
5. **`CLAUDE.md` is huge.** The change log has paragraph-long entries, and the "update every commit" rule makes each
   commit heavier.
6. **Bundle:** one 738 kB main chunk (223 kB gzip) plus an 820 kB lazy `three` chunk (`Vfx`). The Rulebook, Codex,
   Deck Builder and Lobby are not split out.
7. **Engine data coupling:** the engine reads a global mutable `CARDS` / `getDef`, tests mutate it, and `CardDef` is a
   growing bag of optional fields. Medium concern, not urgent.
8. **Environment and CI:** `jsdom` is missing in some checkouts, so the `ui` vitest project does not run there.
   `CLAUDE.md` lists two lint warnings while the lint script allows zero, so CI status needs checking.

## Phases

| # | Phase | Size | Risk | Gate |
|---|---|---|---|---|
| 0 | **Safety net (DONE).** Fix the local `npm ci`, get lint and CI green (both known warnings). Add a lint ban on `Math.random` and `Date` in `src/engine`. Check in a golden-trace test (about 200 seeded AI-vs-AI games: action log plus state hash). Fix the flaky `customDecks` id-collision test. | 1-2 days | low | tests green, trace recorded |
| 1 | **Mechanical splits (DONE).** Split `index.css` by system (board, fx, menus, codex), imported by component. Move the change log to `CHANGELOG.md` and the mechanics catalogue to `docs/MECHANICS.md`, so `CLAUDE.md` keeps rules and commands. Lazy-load the Rulebook, Codex, Deck Builder and Lobby. | 1-2 days | very low | build output identical, CSS brace check, bundle diff |
| 2 | **UI asks the engine (DONE).** Extract a pure `playOptions` module replacing `Board`'s `canPlay`, cycle, ability, equip and unearth checks, built on `legalActions` and explain-style reasons. Add a property test: UI-enabled actions equal engine-legal actions. | 3-4 days | medium | new property test, scenarios 40/40 |
| 3 | **Interaction as a reducer (DONE, partly: see the result note).** Replace the scattered mode state with one pure `interaction` state machine (idle, castTarget, cycle, ability, equip, unearth, loot, ninjutsu, blockPlan), testable on node without jsdom. Then extract `useBoardHold` and a pure `autopilot(state, me)` for the auto-skip and auto-resolve rules. `Board` ends as roughly 400 lines of composition. | 4-6 days | medium-high | state-machine tests, smoke 8/8, real browser at 4 widths |
| 4 | **Pure fx cues (DONE).** `fxCues(before, after, ctx)` becomes the one place that diffs states, absorbing the existing cue helpers and the trigger loop. `BoardFx` only schedules and plays them. | 2-3 days | medium | cue tests, visual spot checks |
| 5 | **Store and engine structure (optional; DONE, in part).** Split `gameStore` into a match session (modes, net, resume) and telegraph timing behind the same Zustand API. Split `reducer.ts` by domain (combat, cast, triggers, effects, graveyard). Freeze the card registry and give tests a registration helper. | 5+ days | high | golden trace, `SEEDS=100` fuzz, PvP replay |

| 6 | **Docs and Board wiring (DONE).** Move the "UI systems worth knowing" section out of `CLAUDE.md` into `docs/UI_SYSTEMS.md`; take the drag, tired-shake and derived-flag code out of `Board`. | 1 day | low | tests green, real browser |

Order notes: Phases 0 and 1 are safe at any time. Phase 2 has the best return for the least risk (it removes rules
living in two places). Phase 3 is where most bugs will hide, so do it only with Phase 2 in place.

Phase 0 result: CI lint is green again (the two warnings were fixed); `npm install` restored eslint and jsdom locally; an
ESLint rule now bans nondeterminism in `src/engine` and `src/ai`; the golden-trace test (`src/engine/__tests__/golden.test.ts`)
fingerprints 224 seeded games in about 5 s; the flaky custom-deck id test was a real (rare) id collision and is fixed in
`newCustomId`. The golden trace is the gate for every later phase: it must stay green through Phases 1-5, and is regenerated
(`UPDATE_GOLDEN=1`) only for an intended change in play.

Phase 1 result: `index.css` is 16 topical files imported in the original order (built CSS byte-identical; not per component, because
the cascade depends on order); the Field Manual's book, the Codex and the Deck Builder are lazy chunks (main bundle 737.8 to 691.8 kB,
223.2 to 208.8 kB gzip); `CLAUDE.md` shrank from 80 KB to 36 KB (mechanics to `docs/MECHANICS.md`, change log to
`docs/CHANGELOG.md`); the docs gate now requires an entry in `docs/CHANGELOG.md`. Left alone on purpose: the lobby (the store imports
Supabase statically, so lazy-loading it saves almost nothing) and the "UI systems worth knowing" section of `CLAUDE.md`, which is the
biggest part left (about 70 lines) and could move to `docs/UI_SYSTEMS.md` later.

Phase 2 result: `src/ui/playOptions.ts` turns `legalActions` into card-id sets and `Board` reads them instead of its own predicates (the file lost
about 30 net lines; the rules it copied are gone). Built on `legalActions` directly rather than new "explain"-style reasons: the board only
needs lit or dimmed, and the targeting prompts already carry their own messages. The property test compares the sets with the old Board
predicates over 50k+ states and found two real UI bugs (instants lit in the End phase; spells lit when the only target is hexproof or an
unpayable ward). Left in `Board` on purpose: target-picking and the other modes (Phase 3). Not run here: scenarios and smoke (no Playwright).

Phase 3 result: `src/ui/interaction.ts` is the pure machine (`step(state, event, ctx)` returns the next state and effects; a `mode` layer, one at a
time, over the attacker / block picks); `useInteraction.ts` runs it, `autopilot.ts` + `useAutopilot.ts` hold the auto-skip / auto-block rules,
`useBoardHold.ts` the banner hold. `Board.tsx` was 1,269 lines after the machine (was 1,568). Phase 3 leftover, done afterwards: the coach tip is the pure
`coachTip.ts` (7 tests; 12 hand mutations all fail one), and `ActionBar`, `Battlefield`, `PlayerDock`, `BoardPrompts` and `GameMenus` are
components moved out verbatim, with `useAnnouncements` (log banner, autopilot, "blocked!" banner, impact delays; the effect order is kept) and
`useHasteTags` as hooks. `Board.tsx` is now 547 lines: **still above the "about 400" target**; what is left is the wiring (store selectors,
the machine, drag-to-play / drag-to-attack, derived flags, the overlay siblings), which is better kept in one place than spread over more hooks. The machine's
property test (taps only ever send legal actions) found a real bug (the avatar was tappable for creature-only spells). Not run here: scenarios,
smoke (no Playwright) and phone widths; the owner should run `npm run qa:scenarios` and `npm run qa:smoke` where Playwright exists before
relying on this.

Phase 4 result: `src/ui/fxCues.ts` is the one pure diff (`fxCues(before, after, { reducedMotion })` returns an `FxPlan` of plain data with every
delay already worked out; it calls the existing `momentCues` / `zoneCues` / `triggerCues`, which keep their own tests, and the formerly inline spell-trigger
loop became its `spellTriggers`). `BoardFx.tsx` went from 1,004 to 815 lines and keeps only DOM lookups, timers, store pushes and the animations. The
gate was stronger than "cue tests": `fxCues.node.test.ts` copies the old inline logic and compares it with the plan over every step of whole AI-vs-AI games
(9,414 steps, every deck pair, reduced motion on one step in seven), checks the games reach each cue, and adds hand-built steps for what the AI rarely does;
20 mutations of `fxCues.ts` each fail a test. Not run: scenarios and smoke (no Playwright), phone widths, and the first-strike cinematic and a blocked
clash in a real browser (an unblocked first-striker attack, a Scorch kill with a Pyre Adept trigger and the cast / trigger spotlights were driven for real; the
rest is covered by the plan comparison, since the playing code is a straight transcription of the old code).

Phase 5 result: `reducer.ts` (863 lines) is now the `applyAction` switch only (329 lines) over four modules, moved verbatim: `zones.ts` (moving cards, mana,
tokens), `effects.ts` (`applyEffect` and the small triggers that call it), `deaths.ts` (deaths, Undying, static abilities, the life check) and `combat.ts` (combat
damage, the end step, turn start, attack triggers). They import one way, so there is no cycle. Gate: the golden trace (224 games, every state fingerprint) unchanged,
all engine tests, and `SEEDS=100` fuzz. The store's pure part moved to `src/store/telegraph.ts` (`telegraphFor`, `spotlightFor`, `phasePauseMs`, the `Telegraph` and
`Spotlight` types), with tests; `gameStore.ts` went from 540 to 432 lines and keeps the timers, the net and the session. The card registry gained `registerCard` /
`unregisterCard` / `patchCard`; 13 test files and the fuzz oracle's equipment setup use them, and ESLint forbids writing to `CARDS` anywhere else. **Left out on
purpose:** (1) splitting the store into a separate "match session" object: the mode switch, the net handlers, the AI scheduler and the stats feed all close over the
same `set` / `get`, so a split would mean threading them through a context with no behaviour gain and a real risk to PvP, and the timing logic that was worth
isolating is now isolated; (2) freezing the shipped card definitions: the fuzz oracle's keyword sprinkling edits shipped defs in place for its stress games and
restores them, so a freeze would need that oracle rewritten around `patchCard` first. Not run: scenarios, smoke (no Playwright) and a PvP replay across two real
clients (the replay path is `applyAction` on both sides, covered by the golden trace and fuzz, and the store's PvP tests pass).

Phase 6 result: `CLAUDE.md` went from 39 KB to 25 KB (the 70-line UI section is `docs/UI_SYSTEMS.md`; `CLAUDE.md` keeps a pointer and the three rules that bite most often: Framer owns card transforms, the board draws the held state, fx overlays sit outside `.board`). `Board.tsx` went from 547 to 461 lines: `useBoardDrag.ts` (drag a hand card onto your field, drag a ready creature onto the enemy zone), `useDenyTired.ts` and the pure `boardFlags.ts` (`canAnyAttack`, `canAnyBlock`, `instantInHand`, `anyCyclable`, `anyActivatable`, `noMovesLeft` and the per-card equip / unearth / flashback answers). `boardFlags.node.test.ts` compares the flags with a copy of the old inline logic over every sixth step of the real games and scrambled copies, both players, and requires every flag to have been seen both ways; 13 mutations of `boardFlags.ts` each fail a test (one first survived, flashback alone keeping "no moves left" false, and got its own test). **The "about 400" target is still not met** (461): what remains is the store selectors, the interaction wiring, the hold / hover effects and the overlay siblings, one coherent job; splitting it further would only move props around. Checked in a real browser at 469px: a drag to play a land, a drag to attack (arrives in combat with the creature picked), the tired-creature shake and tear. Not run: scenarios and smoke (no Playwright), desktop and small-phone widths, two-client PvP.

## Not recommended

- A framework or state-library swap (Redux, XState, ECS).
- Replacing framer-motion.
- Rewriting the engine or the AI.

None of these fixes a real pain, and each puts online replay at risk.

## Open questions

- Ship Equipment (the one thing left from Phase 4) first? It adds yet another `Board` mode, so finishing it first is
  recommended.
- Is Phase 5 worth its risk, or stop after Phase 4? (Phase 5 went ahead in part; its leftovers, the match-session split and freezing the shipped cards, are still open, and still not recommended without a reason.)
- Does PvP have players with saved matches? If so, Phase 5 needs a compatibility check before it starts.
