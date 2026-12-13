import type { GameState, PlayerId } from '../engine/types';
import { actorOf, canBlock, isCreature, legalActions } from '../engine/rules';

// What the phase banner says, as a pure function of the game state so it can be tested without a
// browser. `mine` is whose TURN it is from the local player's seat (the banner's colour: cyan for
// you, red for the enemy); the hint line says what the local player is expected to do now.

export interface PhaseBannerInfo {
  /** Changes whenever the phase, the turn or its owner changes: the banner re-plays on a new key. */
  key: string;
  mine: boolean;
  turnLabel: string;
  title: string;
  hint: string;
  /** A pass-through phase (End): its banner is brief (END_BANNER_MS). */
  short: boolean;
}

export function phaseBannerInfo(game: GameState, localId: PlayerId): PhaseBannerInfo {
  if (game.phase === 'mulligan') {
    // The opening-hand decision: it belongs to whoever is deciding, not to a turn owner.
    const deciding = game.mulligan?.deciding ?? game.active;
    const mine = deciding === localId;
    return {
      key: `mulligan:${deciding}:${game.mulligan?.taken[deciding] ?? 0}`,
      mine,
      turnLabel: mine ? 'Your decision' : "Enemy's decision",
      title: 'Opening hand',
      hint: mine ? 'Keep this hand, or mulligan' : 'Enemy is deciding',
      short: false,
    };
  }
  const mine = game.active === localId;
  const youAct = actorOf(game) === localId; // in the block step the DEFENDER acts, not the turn owner
  let title: string;
  let hint: string;
  switch (game.phase) {
    case 'main1':
      title = 'Main phase';
      hint = mine ? 'Play lands and cast spells' : 'Enemy is making their plays';
      break;
    case 'combat_attack':
      title = 'Attack phase';
      hint = mine ? 'Choose your attackers' : 'Enemy is choosing attackers';
      break;
    case 'combat_block':
      title = 'Block phase';
      hint = youAct ? 'Choose your blockers' : 'Enemy is choosing blockers';
      break;
    default:
      title = 'End phase';
      hint = mine ? 'Pass the turn' : 'Enemy is wrapping up';
  }
  return {
    key: `${game.turn}:${game.active}:${game.phase}`,
    mine,
    turnLabel: mine ? 'Your turn' : "Enemy's turn",
    title,
    hint,
    short: game.phase === 'end',
  };
}

/**
 * The block step with nothing to decide: the defender has no creature that can block any attacker (none untapped, or
 * every attacker flies and they have no flyer or reach) AND nothing they could legally cast (an instant or flash card they can afford AND aim).
 * The block banner is skipped then, and the Board lets the damage through (it used to wait for a click). Pure.
 */
export function blockStepIsEmpty(game: GameState): boolean {
  if (game.phase !== 'combat_block') return false;
  const defenderId: PlayerId = game.active === 'A' ? 'B' : 'A';
  const defender = game.players[defenderId];
  const attackers = game.players[game.active].battlefield.filter((c) => game.combat?.attackers.includes(c.iid));
  if (defender.battlefield.some((b) => isCreature(b) && attackers.some((a) => canBlock(b, a)))) return false;
  // ...and nothing they could legally cast. This asks the engine (the same answer the board's "cast a glowing card" hint and its
  // "Let it through" button use): an instant they can afford but cannot aim (Take Counter with no tapped creature to destroy) is no
  // reason to wait, and waiting on it left the step with no button and no auto-pass.
  return legalActions(game, defenderId).length === 0;
}
