import { getDef } from '../cards/cards';
import { canAttack, hasKeyword, isCreature } from '../engine/rules';
import type { CardInstance, GameState, PlayerId } from '../engine/types';
import { opponentOf } from '../engine/types';
import type { PlayOptions } from './playOptions';

export interface BoardFlags {
  /** Some creature of the active player could attack / some creature of the defender is untapped: whether to show the combat buttons at all. */
  canAnyAttack: boolean;
  canAnyBlock: boolean;
  /** The block step and the defender holds a castable instant or flash card (the "...or cast a glowing card" hint). */
  instantInHand: boolean;
  anyCyclable: boolean;
  anyActivatable: boolean;
  /** Nothing castable, no flashback / unearth / cycle / ability: End Turn is all that is left. */
  noMovesLeft: boolean;
  canUnearth: (c: CardInstance) => boolean;
  canFlashback: (c: CardInstance) => boolean;
  canEquip: (c: CardInstance) => boolean;
}

/** The yes / no questions the board asks of a state to decide which buttons and hints to show. Pure: every card answer comes from `opts` (the engine's `legalActions`, see playOptions.ts). */
export function boardFlags(game: GameState, localId: PlayerId, opts: PlayOptions): BoardFlags {
  const me = game.players[localId];
  const canPlay = (c: CardInstance) => opts.playable.has(c.iid);
  const canUnearth = (c: CardInstance) => opts.unearthable.has(c.iid);
  const canFlashback = (c: CardInstance) => opts.flashbackable.has(c.iid);
  const canEquip = (c: CardInstance) => opts.equippable.has(c.iid);
  const anyCyclable = me.hand.some((c) => opts.cyclable.has(c.iid));
  const anyActivatable = me.battlefield.some((c) => opts.activatable.has(c.iid));
  return {
    canAnyAttack: game.players[game.active].battlefield.filter(isCreature).some(canAttack),
    canAnyBlock: game.players[opponentOf(game.active)].battlefield.some((c) => isCreature(c) && !c.tapped),
    instantInHand:
      game.phase === 'combat_block' && me.hand.some((c) => (getDef(c.def).type === 'instant' || hasKeyword(c, 'flash')) && canPlay(c)),
    anyCyclable,
    anyActivatable,
    noMovesLeft: !me.hand.some(canPlay) && !me.graveyard.some(canFlashback) && !me.graveyard.some(canUnearth) && !anyCyclable && !anyActivatable,
    canUnearth,
    canFlashback,
    canEquip,
  };
}
