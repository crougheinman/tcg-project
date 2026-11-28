import { createInitialState } from '../../../engine/state';
import { applyAction } from '../../../engine/reducer';
import { actorOf } from '../../../engine/rules';
import type { CardInstance, GameState, PlayerId } from '../../../engine/types';
import { pickAction } from '../../../ai/ai';
import { CARDS, getDef, isToken } from '../../../cards/cards';
import { DECK_LIST } from '../../../cards/decks';

// Game states for the UI's property tests: real AI-vs-AI games (every ordered deck pair, two seeds), and the same states
// with their zones scrambled so the rare cases (hexproof, ward, equipment, unearth, flashback, tapped targets) turn up.

export function* states(): Generator<GameState> {
  let pair = 0;
  for (const a of DECK_LIST) {
    for (const b of DECK_LIST) {
      if (a.id === b.id) continue;
      pair++;
      for (let k = 1; k <= 2; k++) {
        let g = createInitialState(k * 7919 + pair * 104729, a.cards, b.cards);
        for (let steps = 0; !g.winner && steps < 400; steps++) {
          yield g;
          g = applyAction(g, pickAction(g, actorOf(g)));
        }
      }
    }
  }
}

// Every step of the same real games as a (before, after) pair: what the board's fx diff sees each time the state changes.
export function* transitions(): Generator<{ before: GameState; after: GameState }> {
  let prev: GameState | null = null;
  for (const g of states()) {
    // `states` yields a game's states in order; a new game starts again at turn 1 with a different seed
    if (prev && prev.seed === g.seed) yield { before: prev, after: g };
    prev = g;
  }
}

// A real state, with the zones scrambled: random cards (any non-token def) in both hands, graveyards and battlefields, random
// tapped / summoning-sick flags, random land-drop. Phase, active player and combat are kept from the real state, so every phase and
// the block step occur. This reaches what AI games rarely do: hexproof targets, wards, equipment, unearth, flashback, tapped targets.
export const IDS = Object.keys(CARDS).filter((id) => !isToken(id));
export function scramble(g: GameState, rnd: () => number): GameState {
  const s = structuredClone(g);
  let n = 0;
  const pick = () => IDS[Math.floor(rnd() * IDS.length)];
  const card = (owner: PlayerId): CardInstance => ({ iid: `x${n++}`, def: pick(), owner, tapped: rnd() < 0.4, summoningSick: rnd() < 0.3, damage: 0, buffP: 0, buffT: 0, blitz: false });
  for (const pid of ['A', 'B'] as PlayerId[]) {
    const p = s.players[pid];
    p.hand = Array.from({ length: Math.floor(rnd() * 7) }, () => card(pid));
    p.graveyard = Array.from({ length: Math.floor(rnd() * 5) }, () => card(pid));
    const lands = Array.from({ length: Math.floor(rnd() * 7) }, () => ({ ...card(pid), def: 'aether_well', tapped: rnd() < 0.3 }));
    p.battlefield = [...lands, ...Array.from({ length: Math.floor(rnd() * 5) }, () => card(pid)).filter((c) => getDef(c.def).type !== 'land')];
    p.landPlayedThisTurn = rnd() < 0.5;
  }
  return s;
}
export function mulberry(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
