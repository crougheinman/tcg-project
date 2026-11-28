import { canAttack, isCreature } from '../engine/rules';
import type { Action, GameState, PlayerId } from '../engine/types';
import { opponentOf } from '../engine/types';
import { blockStepIsEmpty } from './phaseInfo';

// The two moves the board makes FOR the player when there is nothing to decide, as one pure function.
//
//   skipCombat    your attack step, and no creature of yours can attack
//   passBlocks    your block step, and nothing of yours can block (and no instant to cast): let the damage through
//
// `autopilot` only says what should happen, why, and under which key (so the board does it once per combat). The board owns the
// timing: it shows the notice, waits (longer in guided mode so a learner can read why) and then sends the action if the phase is
// still the same. Online, only the local player's own steps are ever auto-played (`me`).

export interface AutoMove {
  kind: 'skipCombat' | 'passBlocks';
  key: string; // once per combat: turn and player
  text: string; // the notice
  ms: number; // how long the notice stays (before the guided-mode stretch)
  action: Action; // what is sent after the delay
  phase: GameState['phase']; // ...but only if the game is still in this phase
}

/** `mode`: 'hotseat' lets either side's step auto-play; otherwise only `me`'s. */
export function autopilot(game: GameState, mode: string, me: PlayerId): AutoMove | null {
  if (game.winner || game.pending) return null;

  if (game.phase === 'combat_attack') {
    if (!(mode === 'hotseat' || game.active === me)) return null;
    const creatures = game.players[game.active].battlefield.filter(isCreature);
    if (creatures.some(canAttack)) return null; // a reason to attack: let the player choose
    return {
      kind: 'skipCombat',
      key: `${game.turn}-${game.active}`,
      text: `⚔ Combat skipped — ${creatures.length === 0 ? 'no creatures to attack with' : 'your creatures are not ready (summoning sick)'}`,
      ms: 3000,
      action: { type: 'advance' },
      phase: 'combat_attack',
    };
  }

  if (game.phase === 'combat_block') {
    const defender = opponentOf(game.active);
    if (!(mode === 'hotseat' || defender === me)) return null;
    // Nothing to decide: no creature can block any attacker (a flyer with no flyer or reach to meet it counts) and no affordable
    // instant they might want to cast. The block banner is skipped for the same reason (blockStepIsEmpty).
    if (!blockStepIsEmpty(game)) return null;
    return {
      kind: 'passBlocks',
      key: `${game.turn}-${defender}`,
      text: '🛡 No blockers — damage goes through',
      ms: 2200,
      action: { type: 'declareBlockers', blocks: {} },
      phase: 'combat_block',
    };
  }
  return null;
}
