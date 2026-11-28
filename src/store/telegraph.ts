import type { Action, CardInstance, GameState, PlayerId, Target } from '../engine/types';
import { actorOf, blitzCue, isFlashCast } from '../engine/rules';
import { getDef } from '../cards/cards';
import { isIaijutsuOnHana } from '../ui/cinematics';
import { blockStepIsEmpty } from '../ui/phaseInfo';
import {
  CAST_MS,
  CHARGE_MS,
  CHARGE_SPELLS,
  CUTIN_MS,
  CUTINS,
  END_PAUSE_MS,
  FLASH_CUTINS,
  HEAL_MS,
  HEAL_SPELLS,
  IAIJUTSU_MS,
  PHASE_PAUSE_MS,
  SKILL_CREATURES,
  SMOKE_MS,
  SMOKE_SPELLS,
  skillMs,
  type CutInKind,
} from '../ui/fxTiming';

// What the store decides about the TIME around an action, as pure functions of the game state: whether a cast telegraphs (a lead-in
// that delays it, vs AI and hotseat only), which card floats in the spotlight for it, and how long the AI waits after a phase change.
// The store owns the timers; this owns the answers, so they can be tested without one.

/** A spell or skill mid-lead-in: its action is deferred until `ms` have passed, while the board plays the matching effect. */
export interface Telegraph {
  casterId: PlayerId;
  def: string;
  /** charge: a burn orb at the caster; smoke: smoke at the target; heal: a green ritual at the caster; cast: a plain spotlight window. */
  kind: 'charge' | 'smoke' | 'heal' | 'cast';
  ms: number;
  target?: Target;
}

export interface Spotlight {
  id: number;
  card: CardInstance;
  ownerId: PlayerId;
  label: string;
  ms: number;
  /** This cast is an ultimate: its face cuts in across the screen (CutIn). */
  cutIn?: CutInKind;
  /** A full-screen film instead of the floating card (Iaijutsu Strike on Hana). */
  cinematic?: 'iaijutsu';
  /** When it went up (Date.now()), so a later effect can wait out what is left of it. Set by pushSpotlight. */
  at: number;
}

/** A card the player can cast right now by id: from the hand, or from the graveyard (flashback). */
function castableCard(p: GameState['players'][PlayerId], iid: string): CardInstance | undefined {
  return p.hand.find((c) => c.iid === iid) ?? p.graveyard.find((c) => c.iid === iid);
}

// Should this cast telegraph (delay its resolution so BoardFx can play a lead-in)?
// Returns the telegraph descriptor, else null. PvP is excluded by the caller (it would desync timing).
export function telegraphFor(g: GameState, action: Action): Telegraph | null {
  if (action.type !== 'castSorcery' && action.type !== 'castCreature') return null;
  // instants can be cast off-turn while blocking -> caster is whoever may act now
  const casterId = actorOf(g);
  const card = castableCard(g.players[casterId], action.iid);
  if (!card) return null;
  const blitz = blitzCue(g.players[casterId], card);
  if (action.type === 'castCreature') {
    // Beast Blitz: only when Kunoichi and a beast meet (she enters with a beast out, or a beast enters
    // with her out); on her own she is a plain creature. Other skills fire the moment they are cast.
    if (blitz) return { casterId, def: card.def, kind: 'cast', ms: CUTIN_MS };
    if (isFlashCast(g, card) && FLASH_CUTINS[card.def]) return { casterId, def: card.def, kind: 'cast', ms: CUTIN_MS };
    const skill = SKILL_CREATURES[card.def];
    return skill && skill !== 'Beast Blitz' ? { casterId, def: card.def, kind: 'cast', ms: skillMs(skill) } : null;
  }
  if (CHARGE_SPELLS.has(card.def) && getDef(card.def).effect?.type === 'damage') return { casterId, def: card.def, kind: 'charge', ms: CHARGE_MS };
  if (SMOKE_SPELLS.has(card.def)) return { casterId, def: card.def, kind: 'smoke', ms: SMOKE_MS, target: action.target };
  if (HEAL_SPELLS.has(card.def)) return { casterId, def: card.def, kind: 'heal', ms: HEAL_MS[card.def] ?? 2000 };
  // Iaijutsu Strike on Hana: the blackout film plays first, then the spell resolves
  if (isIaijutsuOnHana(g, action, card)) return { casterId, def: card.def, kind: 'cast', ms: IAIJUTSU_MS };
  // every other sorcery/instant: a plain spotlight window, no extra effect
  return { casterId, def: card.def, kind: 'cast', ms: blitz ? CUTIN_MS : CAST_MS };
}

// The card to float in the spotlight for this action, read BEFORE the action is applied
// (the card leaves the hand). Null for actions that have no cast moment.
export function spotlightFor(g: GameState, action: Action, ms: number): Omit<Spotlight, 'id' | 'at'> | null {
  if (action.type !== 'castSorcery' && action.type !== 'castCreature') return null;
  const casterId = actorOf(g);
  const card = castableCard(g.players[casterId], action.iid);
  if (!card) return null;
  const blitz = blitzCue(g.players[casterId], card);
  if (action.type === 'castCreature') {
    // Beast Blitz features Kunoichi (the one entering, or the one already out when a beast arrives)
    if (blitz) return { card: blitz.show, ownerId: casterId, label: '✦ Beast Blitz', ms: Math.max(ms, CUTIN_MS), cutIn: 'blitz' };
    if (isFlashCast(g, card) && FLASH_CUTINS[card.def]) return { card, ownerId: casterId, label: '✦ Flash', ms: Math.max(ms, CUTIN_MS), cutIn: FLASH_CUTINS[card.def] };
    const skill = SKILL_CREATURES[card.def];
    return skill && skill !== 'Beast Blitz'
      ? { card, ownerId: casterId, label: `✦ ${skill}`, ms: Math.max(ms, skillMs(skill)), ...(CUTINS[skill] ? { cutIn: CUTINS[skill] } : {}) }
      : null;
  }
  if (isIaijutsuOnHana(g, action, card)) {
    return { card, ownerId: casterId, label: 'Iaijutsu', ms: IAIJUTSU_MS, cinematic: 'iaijutsu' };
  }
  return {
    card,
    ownerId: casterId,
    label: getDef(card.def).type === 'instant' ? 'Instant' : 'Casting',
    ms: blitz ? Math.max(ms, CUTIN_MS) : ms,
    ...(blitz ? { cutIn: 'blitz' as const } : {}),
  };
}

/** How long the AI waits after a phase or turn change so its banner can be read: none when no banner is shown (an empty block step). */
export function phasePauseMs(prev: GameState, next: GameState): number {
  if (next.phase === prev.phase && next.active === prev.active) return 0;
  if (blockStepIsEmpty(next)) return 0;
  return next.phase === 'end' ? END_PAUSE_MS : PHASE_PAUSE_MS;
}
