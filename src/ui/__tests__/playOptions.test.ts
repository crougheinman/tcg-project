import { describe, it, expect } from 'vitest';
import { createInitialState } from '../../engine/state';
import { applyAction } from '../../engine/reducer';
import { activateError, actorOf, availableMana, equipOptions, hasKeyword, isCreature, isLand } from '../../engine/rules';
import { needsTarget, type CardInstance, type GameState, type PlayerId } from '../../engine/types';
import { pickAction } from '../../ai/ai';
import { CARDS, getDef, isToken } from '../../cards/cards';
import { DECK_LIST } from '../../cards/decks';
import { playOptions } from '../playOptions';

// REFERENCE: the rules the Board used to keep for itself, copied from before the move to playOptions. They are the independent
// side of this test: playOptions reads the engine's `legalActions`, and the two must agree on every state a real game reaches,
// except where the old copy was wrong (those cases are listed under KNOWN DIFFERENCES, each with the reason).
function reference(game: GameState, pid: PlayerId) {
  const me = game.players[pid];
  const opp = game.players[pid === 'A' ? 'B' : 'A'];
  const myTurnToAct = !game.winner && actorOf(game) === pid;
  const playable = new Set<string>();
  const cyclable = new Set<string>();
  const activatable = new Set<string>();
  const equippable = new Set<string>();
  const unearthable = new Set<string>();
  const flashbackable = new Set<string>();
  const mana = availableMana(me);
  const canPlay = (c: CardInstance): boolean => {
    if (!myTurnToAct || game.pending) return false;
    const def = getDef(c.def);
    const sorcerySpeed = game.phase === 'main1';
    if (def.type === 'land') return sorcerySpeed && !me.landPlayedThisTurn;
    if (def.type === 'equipment') return sorcerySpeed && def.cost <= mana;
    if (def.type === 'creature') return (sorcerySpeed || (hasKeyword(c, 'flash') && game.phase !== 'end')) && def.cost <= mana;
    if (def.type === 'sorcery' || def.type === 'instant') {
      if (def.type === 'sorcery' && !sorcerySpeed) return false;
      if (def.blockOnly && game.phase !== 'combat_block') return false;
      if (def.cost > mana) return false;
      if (def.effect?.type === 'buff') return me.battlefield.some(isCreature) || opp.battlefield.some(isCreature);
      if (def.effect?.type === 'ramp') return me.hand.some(isLand);
      if (def.effect?.type === 'bounce') return me.battlefield.concat(opp.battlefield).some(isCreature);
      if (def.effect?.type === 'destroy') return me.battlefield.concat(opp.battlefield).some((x) => isCreature(x) && x.tapped);
      return true;
    }
    return false;
  };
  const noPending = myTurnToAct && !game.pending && !game.winner;
  for (const c of me.hand) {
    if (canPlay(c)) playable.add(c.iid);
    const cost = getDef(c.def).cycling;
    if (noPending && game.phase === 'main1' && cost !== undefined && cost <= mana) cyclable.add(c.iid);
  }
  for (const c of me.battlefield) if (noPending && isCreature(c) && getDef(c.def).activated && !activateError(game, me, c)) activatable.add(c.iid);
  if (noPending && game.phase === 'main1') for (const o of equipOptions(game, pid)) equippable.add(o.equipment);
  for (const c of me.graveyard) {
    const def = getDef(c.def);
    if (noPending && game.phase === 'main1' && def.unearth !== undefined && def.type === 'creature' && def.unearth <= mana) unearthable.add(c.iid);
    if (myTurnToAct && !game.pending && def.flashback !== undefined && def.effect && (def.type === 'sorcery' || def.type === 'instant') && !(def.type === 'sorcery' && game.phase !== 'main1') && def.flashback <= mana && !needsTarget(def.effect)) flashbackable.add(c.iid);
  }
  return { playable, cyclable, activatable, equippable, unearthable, flashbackable };
}

const KEYS = ['playable', 'cyclable', 'activatable', 'equippable', 'unearthable', 'flashbackable'] as const;

function* states(): Generator<GameState> {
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

// A real state, with the zones scrambled: random cards (any non-token def) in both hands, graveyards and battlefields, random
// tapped / summoning-sick flags, random land-drop. Phase, active player and combat are kept from the real state, so every phase and
// the block step occur. This reaches what AI games rarely do: hexproof targets, wards, equipment, unearth, flashback, tapped targets.
const IDS = Object.keys(CARDS).filter((id) => !isToken(id));
function scramble(g: GameState, rnd: () => number): GameState {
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
function mulberry(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * KNOWN DIFFERENCES: where the old Board copy said "playable" and the engine says no, the engine is right. Two causes:
 *  1. the end phase: instants looked castable there, but the end phase only offers `advance`;
 *  2. a spell that needs a target when every possible target is out of reach: hexproof (the opponent's creature cannot be targeted)
 *     or ward the caster cannot pay for. The old copy only asked "is there any creature on the board".
 * Anything else, and any card the old copy refused that the engine allows, fails the test.
 */
function explained(g: GameState, pid: PlayerId, iid: string): boolean {
  if (g.phase === 'end') return true;
  const card = g.players[pid].hand.find((c) => c.iid === iid);
  if (!card) return false;
  const def = getDef(card.def);
  const eff = def.effect;
  if (!eff || !needsTarget(eff)) return false;
  const mana = availableMana(g.players[pid]);
  const foe = g.players[pid === 'A' ? 'B' : 'A'];
  const reachable = (c: CardInstance, theirs: boolean) => {
    if (eff.type === 'destroy' && !c.tapped) return false; // only tapped creatures are valid
    if (!theirs) return true;
    if (hasKeyword(c, 'hexproof')) return false;
    return def.cost + (getDef(c.def).ward ?? 0) <= mana;
  };
  const mine = g.players[pid].battlefield.filter(isCreature).filter((c) => reachable(c, false));
  const theirs = foe.battlefield.filter(isCreature).filter((c) => reachable(c, true));
  const playersOk = eff.type === 'damage' && eff.targets !== 'creature'; // a face is always a legal target
  return mine.length === 0 && theirs.length === 0 && !playersOk;
}

describe('playOptions agrees with the rules the Board used to keep', () => {
  it('on real game states and scrambled ones, in every phase, for both players', () => {
    const hits: Record<string, number> = {};
    const bad: string[] = [];
    let n = 0;
    const rnd = mulberry(1234);
    const check = (g: GameState) => {
      for (const pid of ['A', 'B'] as PlayerId[]) {
        n++;
        const want = reference(g, pid);
        const got = playOptions(g, pid);
        for (const key of KEYS) {
          for (const iid of got[key]) {
            hits[key] = (hits[key] ?? 0) + 1;
            if (!want[key].has(iid)) bad.push(`${key}: the engine allows ${iid} but the old rules refused it (${g.phase})`);
          }
          for (const iid of want[key]) if (!got[key].has(iid) && !(key === 'playable' && explained(g, pid, iid))) bad.push(`${key}: the old rules allowed ${iid} and the engine refuses it, unexplained (${g.phase})`);
        }
      }
    };
    let i = 0;
    for (const g of states()) {
      check(g);
      if (i++ % 3 === 0) for (let k = 0; k < 6; k++) check(scramble(g, rnd));
    }
    expect(bad.slice(0, 10)).toEqual([]);
    // the comparison must have exercised every kind of option, or agreeing proves nothing
    expect(n).toBeGreaterThan(50_000);
    for (const key of KEYS) expect(hits[key], key).toBeGreaterThan(30);
  });

  it('offers nothing to the player who is not the actor, nothing while a choice is pending, and nothing after the game ends', () => {
    const empty = (o: ReturnType<typeof playOptions>) => KEYS.every((k) => o[k].size === 0);
    const checked = { idle: 0, pending: 0 };
    for (const g of states()) {
      const actor = actorOf(g);
      expect(empty(playOptions(g, actor === 'A' ? 'B' : 'A'))).toBe(true);
      if (g.pending) { expect(empty(playOptions(g, actor))).toBe(true); checked.pending++; } else checked.idle++;
    }
    expect(checked.pending).toBeGreaterThan(5);
    const over = { ...structuredClone(createInitialState(1, DECK_LIST[0].cards, DECK_LIST[1].cards)), winner: 'A' as const };
    expect(empty(playOptions(over, 'A')) && empty(playOptions(over, 'B'))).toBe(true);
  });

  it('lights up an Aether Well at the start of the turn, and an instant never in the end phase (the old Board got that wrong)', () => {
    let g = createInitialState(7, DECK_LIST[0].cards, DECK_LIST[1].cards);
    while (g.phase === 'mulligan') g = applyAction(g, { type: 'keepHand' });
    const me = actorOf(g);
    const land = g.players[me].hand.find((c) => getDef(c.def).type === 'land');
    if (land) expect(playOptions(g, me).playable.has(land.iid)).toBe(true);
    const warding = { iid: 'w1', def: 'warding_stance', owner: me, tapped: false, summoningSick: false, damage: 0, buffP: 0, buffT: 0, blitz: false } as CardInstance;
    const body = { iid: 'b1', def: 'ashigaru', owner: me, tapped: false, summoningSick: false, damage: 0, buffP: 0, buffT: 0, blitz: false } as CardInstance;
    const well = { ...warding, iid: 'l1', def: 'aether_well' } as CardInstance;
    const test = structuredClone(g);
    test.players[me].hand = [warding];
    test.players[me].battlefield = [well, body];
    test.phase = 'main1';
    expect(playOptions(test, me).playable.has('w1')).toBe(true);
    test.phase = 'end';
    expect(playOptions(test, me).playable.has('w1')).toBe(false);
  });
});
