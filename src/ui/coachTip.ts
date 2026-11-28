import { getDef } from '../cards/cards';
import { isLand } from '../engine/rules';
import type { GameState, PlayerState } from '../engine/types';
import type { Tip } from './GuideCoach';

// Guided mode's coach: which ONE tip fits the situation, as a pure function of it (the Board only draws it). Teaches the core flow:
// lands -> mana -> creatures -> attack -> block. Priority order matters: a pending choice beats aiming, aiming beats "not your turn".

/** The name of the enter-the-battlefield skill waiting on a target ("Whipflash"), for the prompts. A Scry / Loot / Ninjutsu decision may have no card behind it (its `def` is empty). */
export function triggerNameOf(game: GameState): string {
  return game.pending?.def ? (getDef(game.pending.def).skill ?? getDef(game.pending.def).name) : '';
}

/** What a pending enter effect does to the creature you tap, in words (Whipflash hits it, a bounce sends it home). */
export function enterVerbFor(defId: string): string {
  const eff = getDef(defId).onEnter;
  if (eff?.type === 'bounce') return "to return it to its owner's hand";
  return `to deal ${eff?.type === 'damage' ? eff.amount : 1} damage to it`;
}

export interface CoachInput {
  game: GameState;
  guided: boolean;
  /** The match ended by the opponent leaving (no winner in the game state). */
  forfeit: boolean;
  myTurnToAct: boolean;
  me: PlayerState;
  /** A spell is waiting for its target. */
  aiming: boolean;
  /** Ids of the hand cards the engine says can be played now. */
  playable: ReadonlySet<string>;
  canAnyAttack: boolean;
  canAnyBlock: boolean;
  attackerCount: number;
  /** The blocker picked and waiting for its attacker, if any. */
  pendingBlocker: string | null;
}

export function coachTip(i: CoachInput): Tip | null {
  const { game, me } = i;
  if (!i.guided || game.winner || i.forfeit) return null;
  const triggerName = triggerNameOf(game);
  if (game.pending?.kind === 'sacrifice' && i.myTurnToAct)
    return {
      key: 'sacrifice',
      sel: '.player-zone.me .row.creatures',
      text: `✦ ${triggerName}! You must sacrifice a creature. Tap one of yours to give it up.`,
      place: 'above',
    };
  if (game.pending?.kind === 'enter' && i.myTurnToAct)
    return {
      key: 'trigger',
      sel: '.player-zone.opp .row.creatures',
      text: `✦ ${triggerName} triggered! Tap a creature ${game.pending ? enterVerbFor(game.pending.def) : ''}.`,
      place: 'below',
    };
  if (i.aiming)
    return {
      key: 'target',
      sel: '.center',
      text: 'Aim the spell: tap a glowing creature (or an avatar) to hit it. Tap Cancel to back out.',
    };
  if (!i.myTurnToAct)
    return {
      key: 'wait',
      sel: '.player-zone.opp',
      text: "Opponent's turn — watch their plays. If they attack, you'll be asked to block.",
      place: 'below',
    };
  switch (game.phase) {
    case 'main1': {
      if (!me.landPlayedThisTurn && me.hand.some(isLand))
        return {
          key: 'land',
          sel: '.player-dock .hand',
          text: 'Play a land: tap one in your hand. Lands make mana ◈, and mana pays for cards. One land per turn.',
        };
      if (me.hand.some((c) => i.playable.has(c.iid)))
        return {
          key: 'cast',
          sel: '.player-dock .hand',
          text: 'Cast a card: tap or drag it onto the battlefield. The orb number is its mana cost.',
        };
      return {
        key: 'combatgo',
        sel: '.center',
        text: 'Nothing castable? Head to Combat to attack with your creatures. Or just End Turn to skip combat.',
      };
    }
    case 'combat_attack': {
      if (!i.canAnyAttack) return null; // auto-skip banner already explains
      if (i.attackerCount === 0)
        return {
          key: 'pick-attackers',
          sel: '.player-zone.me .row.creatures',
          text: 'Tap the creatures you want to attack with — attackers deal their ⚔ power to the opponent.',
        };
      return {
        key: 'confirm-attack',
        sel: '.center',
        text: 'Ready! Press Attack to send them in. Unblocked attackers hit the opponent’s life.',
      };
    }
    case 'combat_block': {
      if (!i.canAnyBlock) return null; // auto-resolve banner already explains
      if (i.pendingBlocker)
        return {
          key: 'pick-victim',
          sel: '.player-zone.opp .row.creatures',
          text: 'Now tap the attacking creature you want it to block.',
          place: 'below',
        };
      return {
        key: 'pick-blockers',
        sel: '.player-zone.me .row.creatures',
        text: 'Defend! Tap one of your creatures to block — it takes the hit instead of you.',
      };
    }
    case 'end':
      return {
        key: 'end-turn',
        sel: '.center',
        text: 'Press End Turn. Next turn you untap, draw a card, and get fresh mana.',
      };
  }
  return null;
}
