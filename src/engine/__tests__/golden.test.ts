import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInitialState } from '../state';
import { applyAction } from '../reducer';
import { actorOf } from '../rules';
import { pickAction } from '../../ai/ai';
import { DECK_LIST } from '../../cards/decks';

// GOLDEN TRACE. A fixed set of seeded AI-vs-AI games (every ordered deck pairing, a few seeds each) is played and
// reduced to a short fingerprint per game: every action taken plus the whole game state every few steps and at the end.
// A pure refactor of the engine, the AI, the card data or the decks must leave every fingerprint identical; if one
// changes, behaviour changed (online replay would desync). When the change is intended (a rule, a card stat, a deck
// list, an AI tweak), regenerate and say why in the commit:
//
//     UPDATE_GOLDEN=1 npx vitest run --project engine src/engine/__tests__/golden.test.ts
//
// See docs/GIT_CHECKS.md and docs/REFACTOR_PLAN.md (Phase 0).

const FILE = resolve(__dirname, 'golden/trace.json');
const SEEDS_PER_PAIR = 4;
const STATE_EVERY = 8; // hash the full state every N actions (every step would be slow and adds little)
const MAX_STEPS = 2000;

const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 12);

interface Fingerprint {
  id: string;
  steps: number;
  winner: string | null;
  hash: string;
}

function play(deckA: string[], deckB: string[], seed: number): Omit<Fingerprint, 'id'> {
  const h = createHash('sha1');
  let g = createInitialState(seed, deckA, deckB);
  let steps = 0;
  h.update(JSON.stringify(g));
  while (!g.winner && steps < MAX_STEPS) {
    const action = pickAction(g, actorOf(g));
    h.update(JSON.stringify(action));
    g = applyAction(g, action);
    steps++;
    if (steps % STATE_EVERY === 0) h.update(JSON.stringify(g));
  }
  h.update(JSON.stringify(g));
  return { steps, winner: g.winner ?? null, hash: h.digest('hex').slice(0, 12) };
}

function playAll(): Fingerprint[] {
  const out: Fingerprint[] = [];
  let pair = 0;
  for (const a of DECK_LIST) {
    for (const b of DECK_LIST) {
      if (a.id === b.id) continue;
      pair++;
      for (let k = 1; k <= SEEDS_PER_PAIR; k++) {
        const seed = k * 7919 + pair * 104729;
        out.push({ id: `${a.id} vs ${b.id} #${k}`, ...play(a.cards, b.cards, seed) });
      }
    }
  }
  return out;
}

describe('golden trace', () => {
  it('every seeded AI-vs-AI game replays to the same fingerprint', { timeout: 120_000 }, () => {
    const now = playAll();
    if (process.env.UPDATE_GOLDEN) {
      mkdirSync(dirname(FILE), { recursive: true });
      writeFileSync(FILE, JSON.stringify({ games: now, digest: sha(JSON.stringify(now)) }, null, 1) + '\n');
      return; // regenerated: nothing to compare
    }
    expect(existsSync(FILE), 'golden/trace.json is missing: run with UPDATE_GOLDEN=1').toBe(true);
    const golden = JSON.parse(readFileSync(FILE, 'utf8')) as { games: Fingerprint[]; digest: string };
    expect(now.length).toBe(golden.games.length);
    const changed = now.filter((g, i) => JSON.stringify(g) !== JSON.stringify(golden.games[i])).map((g) => g.id);
    expect(changed, `${changed.length} game(s) no longer replay identically`).toEqual([]);
    expect(sha(JSON.stringify(now))).toBe(golden.digest);
  });

  it('is deterministic: the same game twice gives the same fingerprint', () => {
    const [a, b] = [DECK_LIST[0], DECK_LIST[1]];
    expect(play(a.cards, b.cards, 4242)).toEqual(play(a.cards, b.cards, 4242));
  });
});
