# Entity Duel (Arcanum TCG)

A tiny Magic-inspired trading card game. Web + mobile (Capacitor), **Player vs AI** and
**Player vs Player**. 100% free stack.

- **React + Vite + TypeScript** — UI / build
- **Pure-TS deterministic engine** (`src/engine`) — the single source of truth for the rules,
  reused by the AI, by PvP, and by the tests
- **Heuristic AI** (`src/ai`) — runs in-browser, offline, zero cost
- **Supabase Realtime** — PvP transport (lockstep: relay actions only, both clients replay
  through the same engine; no server compute)
- **Zustand** — UI state
- **Capacitor** — Android/iOS wrapper

## Run it

```bash
npm install
npm run dev      # http://localhost:5173  — Play vs AI / Hotseat work with no setup
npm test         # engine + AI tests
npx tsc --noEmit # type-check (also runs as part of `npm run build`)
npm run build    # type-check + production build into dist/
```

`npm install` also switches on the repo's git hooks: every commit and push must touch `CLAUDE.md` and a file under `docs/`
(see `docs/GIT_CHECKS.md`).

## Online PvP (optional, free)

1. Create a free project at https://supabase.com
2. `cp .env.local.example .env.local` and fill in **Project Settings → API**:
   ```
   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
   ```
   (The legacy `VITE_SUPABASE_ANON_KEY` still works as a fallback until Supabase retires it. Never use a
   secret / `service_role` key: it would be shipped to every visitor, so the app refuses it.)
   **On Vercel** (or any host), add the same two variables and mark them **Config**, not Secret: they are
   public by design, and the "remove the public framework prefix" warning is only about that. Then
   **redeploy**: `VITE_` values are baked in at build time.
3. Restart `npm run dev`. The "Online PvP" button is now enabled.
4. **Find a match**: pick a deck, press it, and you are paired with the next player searching (the screen shows how many are). Both players then see a ready screen, press **Ready**, and the game starts after a 3 second countdown.
   Or play a friend: one player **Hosts** (gets a 4-letter room code), the other **Joins** with that code; the same ready screen follows.
   To try online play with no Supabase project, run `npm run dev`, then in two tabs of the same browser run `localStorage.setItem('rt', 'local')` in the console and reload (development only).

No tables or auth setup needed for MVP — PvP uses Realtime broadcast channels only.

## Match statistics (optional, for balancing)

With the same two variables set, every finished match sends one anonymous record (decks, winner, turns, cards played; nothing about
the player) to a `match_stats` table, so balance can be judged from real play. Create the table once: Supabase dashboard → **SQL Editor**
→ paste `supabase/migrations/20261126000000_match_stats.sql` → **Run**. Players can switch it off in the game menu (**Share Stats**).
What is recorded, who can read it, and how to query it: `docs/MATCH_STATS.md`. PvP itself needs no tables.

## Mobile (Capacitor)

Requires Android Studio + SDK (free).

```bash
npm run build
npx cap add android   # once
npx cap sync
npx cap run android
```

## How it works

`applyAction(state, action) => newState` is the whole rules engine — a pure reducer. Shuffles
use a seeded PRNG threaded through the state, so the same seed + same actions always produce the
same game. That determinism is what makes PvP free: clients agree on a seed and exchange only
actions.

### Cards & rules

Single mana resource (lands tap for one mana). Card types: **land**, **creature**,
**sorcery** and **instant**. Phases: Main → Combat (attack → block → damage) → End. Keywords:
**haste**, **flying**, **defender**. Instants can be cast in the attack and block steps (during
the block step only the defender acts). Win by reducing the opponent to 0 life (or decking them
out). Card data lives in `src/cards/cards.ts`; effects are data-driven (`damage`, `draw`, `buff`,
`heal`, `ramp`, `token`, `tapAll`, `destroy`), so most new cards are data, not code. See
`ARCHITECTURE.md` for the engine deep-dive.

### Not implemented (deliberate)

A full priority stack, multicolor mana, deck builder UI, accounts, server-authoritative
anti-cheat. PvP is client-authoritative lockstep with per-client validation; the upgrade path is
a Supabase Edge Function running the same engine unchanged.
