import { describe, expect, it } from 'vitest';
import { getDef } from '../../cards/cards';
import { canAttack, hasKeyword, isCreature } from '../../engine/rules';
import type { CardInstance, GameState, PlayerId } from '../../engine/types';
import { opponentOf } from '../../engine/types';
import { boardFlags } from '../boardFlags';
import { playOptions } from '../playOptions';
import { mulberry, scramble, states } from './helpers/gameStates';

// REFERENCE: the flags as Board computed them inline before they moved to boardFlags.ts (copied, so this is the independent side).
function reference(game: GameState, pid: PlayerId) {
  const opts = playOptions(game, pid);
  const me = game.players[pid];
  const canPlay = (c: CardInstance) => opts.playable.has(c.iid);
  const canCycle = (c: CardInstance) => opts.cyclable.has(c.iid);
  const canActivate = (c: CardInstance) => opts.activatable.has(c.iid);
  const canUnearth = (c: CardInstance) => opts.unearthable.has(c.iid);
  const canFlashback = (c: CardInstance) => opts.flashbackable.has(c.iid);
  const anyCyclable = me.hand.some(canCycle);
  const anyActivatable = me.battlefield.some(canActivate);
  return {
    canAnyAttack: game.players[game.active].battlefield.filter(isCreature).some(canAttack),
    canAnyBlock: game.players[opponentOf(game.active)].battlefield.some((c) => isCreature(c) && !c.tapped),
    instantInHand:
      game.phase === 'combat_block' && me.hand.some((c) => (getDef(c.def).type === 'instant' || hasKeyword(c, 'flash')) && canPlay(c)),
    anyCyclable,
    anyActivatable,
    noMovesLeft: !me.hand.some(canPlay) && !me.graveyard.some(canFlashback) && !me.graveyard.some(canUnearth) && !anyCyclable && !anyActivatable,
  };
}

describe('boardFlags', () => {
  it('agrees with the inline logic the Board used to keep, on real and scrambled states, for both players', () => {
    const rnd = mulberry(99);
    const seen = { instant: 0, noMoves: 0, cycle: 0, activate: 0, attack: 0, block: 0 };
    let n = 0;
    for (const g of states()) {
      if (n++ % 6 !== 0) continue; // every sixth step is plenty (and fast)
      for (const s of [g, scramble(g, rnd)]) {
        for (const pid of ['A', 'B'] as PlayerId[]) {
          const f = boardFlags(s, pid, playOptions(s, pid));
          const r = reference(s, pid);
          expect({
            canAnyAttack: f.canAnyAttack,
            canAnyBlock: f.canAnyBlock,
            instantInHand: f.instantInHand,
            anyCyclable: f.anyCyclable,
            anyActivatable: f.anyActivatable,
            noMovesLeft: f.noMovesLeft,
          }).toEqual(r);
          if (r.instantInHand) seen.instant++;
          if (r.noMovesLeft) seen.noMoves++;
          if (r.anyCyclable) seen.cycle++;
          if (r.anyActivatable) seen.activate++;
          if (r.canAnyAttack) seen.attack++;
          if (r.canAnyBlock) seen.block++;
        }
      }
    }
    // the comparison must have met every flag both ways, or it proves nothing
    for (const [k, v] of Object.entries(seen)) expect(v, k).toBeGreaterThan(0);
  });

  it('answers per card from the engine sets: equip, unearth and flashback', () => {
    const rnd = mulberry(5);
    let n = 0;
    let checked = 0;
    for (const g of states()) {
      if (n++ % 40 !== 0) continue;
      const s = scramble(g, rnd);
      const opts = playOptions(s, 'A');
      const f = boardFlags(s, 'A', opts);
      for (const c of s.players.A.battlefield) {
        expect(f.canEquip(c)).toBe(opts.equippable.has(c.iid));
        checked++;
      }
      for (const c of s.players.A.graveyard) {
        expect(f.canUnearth(c)).toBe(opts.unearthable.has(c.iid));
        expect(f.canFlashback(c)).toBe(opts.flashbackable.has(c.iid));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('a flashback or unearth card alone keeps "no moves left" false', () => {
    const rnd = mulberry(11);
    const found = { flashback: 0, unearth: 0 };
    for (const g of states()) {
      for (const s of [g, scramble(g, rnd), scramble(g, rnd)]) {
        const o = playOptions(s, 'A');
        const me = s.players.A;
        const onlyThis = !me.hand.some((c) => o.playable.has(c.iid) || o.cyclable.has(c.iid)) && !me.battlefield.some((c) => o.activatable.has(c.iid));
        if (!onlyThis) continue;
        const only = (set: ReadonlySet<string>, other: ReadonlySet<string>) =>
          me.graveyard.some((c) => set.has(c.iid)) && !me.graveyard.some((c) => other.has(c.iid));
        if (only(o.flashbackable, o.unearthable)) {
          expect(boardFlags(s, 'A', o).noMovesLeft).toBe(false);
          found.flashback++;
        }
        if (only(o.unearthable, o.flashbackable)) {
          expect(boardFlags(s, 'A', o).noMovesLeft).toBe(false);
          found.unearth++;
        }
      }
    }
    expect(found.flashback).toBeGreaterThan(0);
    expect(found.unearth).toBeGreaterThan(0);
  });
});
