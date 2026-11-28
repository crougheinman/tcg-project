import { describe, expect, it } from 'vitest';
import { createInitialState } from '../../engine/state';
import type { CardInstance, GameState, PlayerId } from '../../engine/types';
import { DECK_LIST } from '../../cards/decks';
import { patchCard } from '../../cards/cards';
import { coachTip, enterVerbFor, triggerNameOf, type CoachInput } from '../coachTip';

const mk = (def: string, n: number): CardInstance => ({ iid: `${def}${n}`, def, owner: 'A', tapped: false, summoningSick: false, damage: 0, buffP: 0, buffT: 0, blitz: false });

function game(phase: GameState['phase'] = 'main1'): GameState {
  const g = createInitialState(3, DECK_LIST[0].cards, DECK_LIST[1].cards);
  g.mulligan = null;
  g.phase = phase;
  g.active = 'A';
  g.players.A.hand = [];
  return g;
}
const input = (g: GameState, o: Partial<CoachInput> = {}): CoachInput => ({
  game: g,
  guided: true,
  forfeit: false,
  myTurnToAct: true,
  me: g.players.A,
  aiming: false,
  playable: new Set(),
  canAnyAttack: true,
  canAnyBlock: true,
  attackerCount: 0,
  pendingBlocker: null,
  ...o,
});
const key = (i: CoachInput) => coachTip(i)?.key ?? null;
const pending = (kind: 'sacrifice' | 'enter', def = ''): GameState['pending'] => ({ kind, source: '', def, controller: 'A' as PlayerId });

describe('coachTip', () => {
  it('says nothing when guided mode is off, the game is over, or the opponent left', () => {
    const g = game();
    expect(coachTip(input(g, { guided: false }))).toBeNull();
    expect(coachTip(input(g, { forfeit: true }))).toBeNull();
    expect(coachTip(input({ ...g, winner: 'A' }))).toBeNull();
  });

  it('a pending choice comes first, then aiming, then "not your turn"', () => {
    const g = game();
    g.pending = pending('sacrifice');
    expect(key(input(g, { aiming: true, myTurnToAct: false }))).toBe('target'); // a choice for someone else is not mine to coach: it falls through to aiming
    expect(key(input(g, { aiming: true }))).toBe('sacrifice');
    g.pending = pending('enter', 'thornwood_brute');
    expect(key(input(g, { aiming: true }))).toBe('trigger');
    g.pending = null;
    expect(key(input(g, { aiming: true }))).toBe('target');
    expect(key(input(g, { myTurnToAct: false }))).toBe('wait');
    g.pending = pending('enter', 'thornwood_brute');
    expect(key(input(g, { myTurnToAct: false }))).toBe('wait'); // an enter choice for the other player is not mine to coach
  });

  it('main phase: land first, then a castable card, then head to combat', () => {
    const g = game();
    g.players.A.hand = [mk('aether_well', 1), mk('ember_sprite', 2)];
    expect(key(input(g, { playable: new Set(['ember_sprite2']) }))).toBe('land');
    g.players.A.landPlayedThisTurn = true;
    expect(key(input(g, { playable: new Set(['ember_sprite2']) }))).toBe('cast');
    expect(key(input(g))).toBe('combatgo'); // nothing playable
  });

  it('attack step: pick attackers, then confirm; nothing when no creature can attack', () => {
    const g = game('combat_attack');
    expect(key(input(g))).toBe('pick-attackers');
    expect(key(input(g, { attackerCount: 2 }))).toBe('confirm-attack');
    expect(coachTip(input(g, { canAnyAttack: false }))).toBeNull();
  });

  it('block step: pick a blocker, then its target; nothing when nothing can block', () => {
    const g = game('combat_block');
    expect(key(input(g))).toBe('pick-blockers');
    expect(key(input(g, { pendingBlocker: 'x' }))).toBe('pick-victim');
    expect(coachTip(input(g, { canAnyBlock: false }))).toBeNull();
  });

  it('end step: end the turn', () => {
    expect(key(input(game('end')))).toBe('end-turn');
  });

  it('names the skill behind a pending enter effect, and says what tapping does', () => {
    const g = game();
    g.pending = pending('enter', 'thornwood_brute');
    expect(triggerNameOf(g)).toBeTruthy();
    expect(coachTip(input(g))!.text).toContain(triggerNameOf(g));
    g.pending = { kind: 'scry', source: '', def: '', controller: 'A', left: 1, seen: 0 };
    expect(triggerNameOf(g)).toBe(''); // a Scry has no card behind it
    expect(enterVerbFor('thornwood_brute')).toBe('to deal 1 damage to it');
    const undo = patchCard('thornwood_brute', { onEnter: { type: 'bounce' } });
    try {
      expect(enterVerbFor('thornwood_brute')).toBe("to return it to its owner's hand");
    } finally {
      undo();
    }
  });
});
