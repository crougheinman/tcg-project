import { getDef } from '../cards/cards';
import {
  availableMana,
  canAttack,
  canTargetCreature,
  castCost,
  equipOptions,
  isCreature,
  ninjutsuOptions,
  spellEffect,
  hasKeyword,
} from '../engine/rules';
import type { Action, CardInstance, GameState, PlayerId, Target } from '../engine/types';
import { needsTarget, opponentOf } from '../engine/types';
import { prune, tapAttacker, tapBlocker } from './blockSelection';
import type { CastOpts } from './CastOptions'; // the options chosen for a spell with a mode, a kicker or an X (a type only: nothing of the component is loaded)
import type { PlayOptions } from './playOptions';

// What the player is in the middle of doing on the board, as one pure state machine.
//
// Board.tsx used to keep this as a dozen separate useState / useRef values (the spell awaiting a target, cycle mode, ability
// mode, the picked equipment, the picked ninja, the chosen attackers, the planned blocks...) with the rules for each tap
// scattered through its click handlers and a few effects. Everything now goes through `step`: it takes the current state,
// one event (a tap, a button, "the situation changed") and the facts it needs about the game (`Ctx`), and returns the next
// state plus the EFFECTS the board must perform (send an action to the engine, show a notice, shake a tired creature).
// Nothing here touches React, the store or the DOM, so every rule is tested on node.
//
// Two layers, because they can overlap in real play:
//   * `mode`      what the next tap means. One at a time: starting another replaces it.
//   * the picks   the attackers chosen, or the blocks being planned. They sit under a mode: you may cast an instant (a
//                 target mode) with attackers already picked, and the picks survive it.

export type Mode =
  | { kind: 'idle' }
  | { kind: 'castOptions'; iid: string } // a modal / kicker / X spell choosing its options
  | { kind: 'castTarget'; iid: string; opts: CastOpts } // a spell waiting for its target
  | { kind: 'cycle' } // choosing a card to cycle
  | { kind: 'ability' } // choosing a creature to use its activated ability
  | { kind: 'equip'; iid: string } // an equipment picked, waiting for the creature to put it on
  | { kind: 'ninjutsu'; ninja: string }; // the Ninjutsu window: a ninja picked, waiting for an unblocked attacker

export interface Interaction {
  mode: Mode;
  attackers: readonly string[]; // chosen to attack, in the order tapped
  blocks: Readonly<Record<string, string>>; // planned blocks: blocker -> attacker
  pending: string | null; // a blocker picked, waiting for the attacker it should take
  autoAttack: string | null; // dragged onto the enemy board in Main: becomes the picked attacker once combat starts
}

export const IDLE: Interaction = { mode: { kind: 'idle' }, attackers: [], blocks: {}, pending: null, autoAttack: null };

/** What the game gives the machine to decide with. `game` is the state the board is DRAWING (held or live). */
export interface Ctx {
  game: GameState;
  localId: PlayerId;
  myTurnToAct: boolean;
  cardsLocked: boolean;
  opts: PlayOptions; // what the engine lets me do with each card (playOptions.ts)
}

export type Event =
  | { type: 'handTap'; iid: string }
  | { type: 'creatureTap'; iid: string; side: PlayerId }
  | { type: 'faceTap'; side: PlayerId }
  | { type: 'equipTap'; iid: string }
  | { type: 'castChosen'; opts: CastOpts } // the options modal's Cast button
  | { type: 'startCycle' }
  | { type: 'startAbility' }
  | { type: 'cancelMode' } // any "Cancel" (and the options modal's)
  | { type: 'skipNinjutsu' }
  | { type: 'confirmAttack' }
  | { type: 'confirmBlocks' }
  | { type: 'armAttack'; iid: string }
  | { type: 'disarmAttack' }
  | { type: 'situation' } // the phase, turn or active player changed: selections do not carry over
  | { type: 'sync' }; // the game moved under the player: drop whatever stopped being true

/** What the board must do about a step. The machine never does any of it itself. */
export type Effect =
  | { kind: 'dispatch'; action: Action } // straight to the store
  | { kind: 'act'; action: Action } // to the store, unless the board is held for a phase banner
  | { kind: 'announce'; text: string; ms: number }
  | { kind: 'deny'; iid: string }; // a summoning-sick creature was tapped: head-shake and a tear

export interface Step {
  state: Interaction;
  effects: Effect[];
}

const same = (state: Interaction): Step => ({ state, effects: [] });
const withMode = (s: Interaction, mode: Mode): Interaction => ({ ...s, mode });
const idle = (s: Interaction): Interaction => (s.mode.kind === 'idle' ? s : withMode(s, { kind: 'idle' }));
const say = (text: string, ms: number): Effect => ({ kind: 'announce', text, ms });

// ---- facts derived from the game (cheap; recomputed where needed) ----

const pendingKind = (c: Ctx) => c.game.pending?.kind;
export const lootPick = (c: Ctx): boolean => pendingKind(c) === 'discard' && c.myTurnToAct;
export const ninjaPick = (c: Ctx): boolean => pendingKind(c) === 'ninjutsu' && c.myTurnToAct;
export const ninjaOptions = (c: Ctx) => (ninjaPick(c) ? ninjutsuOptions(c.game) : []);
const equipOpts = (c: Ctx) => (c.opts.equippable.size > 0 ? equipOptions(c.game, c.localId) : []);
const isInstantLike = (c: CardInstance) => getDef(c.def).type === 'instant' || hasKeyword(c, 'flash');

function controllerOf(c: Ctx, iid: string): PlayerId {
  return c.game.players[c.localId].battlefield.some((x) => x.iid === iid) ? c.localId : opponentOf(c.localId);
}

/** While a spell awaits a target, which creatures may be clicked? */
export function castTargetable(ix: Interaction, c: Ctx, card: CardInstance): boolean {
  if (ix.mode.kind !== 'castTarget') return false;
  const iid = ix.mode.iid;
  const spell = c.game.players[c.localId].hand.find((h) => h.iid === iid);
  const eff = spell ? spellEffect(getDef(spell.def), ix.mode.opts) : undefined;
  const ctrl = controllerOf(c, card.iid);
  if (!canTargetCreature(c.localId, card, ctrl)) return false; // hexproof: not by the opponent's spells
  if (eff?.type === 'damage' && eff.targets === 'player') return false; // aimed at a player only
  if (eff?.type === 'destroy') return card.tapped; // Take Counter: tapped only
  if (eff?.type === 'bite') return ctrl !== c.localId; // a bite needs an opposing creature
  return true; // damage / buff: any creature
}

/** While a spell awaits a target, may a player's avatar be clicked? Only damage that is not creature-only can hit a player (the engine refuses the rest). */
export function playerTargetable(ix: Interaction, c: Ctx): boolean {
  if (ix.mode.kind !== 'castTarget') return false;
  const iid = ix.mode.iid;
  const spell = c.game.players[c.localId].hand.find((h) => h.iid === iid);
  const eff = spell ? spellEffect(getDef(spell.def), ix.mode.opts) : undefined;
  return eff?.type === 'damage' && eff.targets !== 'creature';
}

/** Does this battlefield creature glow as a valid target for whatever the player is doing? */
export function creatureTargetable(ix: Interaction, c: Ctx, card: CardInstance, side: PlayerId): boolean {
  const { game, localId, myTurnToAct } = c;
  const m = ix.mode;
  if (castTargetable(ix, c, card)) return true;
  if (game.pending?.kind === 'enter' && card.iid !== game.pending.source && canTargetCreature(localId, card, side)) return true;
  if (game.pending?.kind === 'sacrifice' && myTurnToAct && side === localId) return true;
  if (m.kind === 'ability' && side === localId && c.opts.activatable.has(card.iid)) return true;
  if (m.kind === 'equip' && side === localId) {
    const eq = m.iid;
    if (equipOpts(c).some((o) => o.equipment === eq && o.creature === card.iid)) return true;
  }
  if (m.kind === 'ninjutsu' && ninjaPick(c) && side === localId) {
    const ninja = m.ninja;
    if (ninjaOptions(c).some((o) => o.ninja === ninja && o.attacker === card.iid)) return true;
  }
  return false;
}

/** How a card in my hand is drawn right now: dimmed, glowing, draggable onto the field. */
export function handView(ix: Interaction, c: Ctx, card: CardInstance): { dim: boolean; glow: boolean; draggable: boolean } {
  const { game, cardsLocked } = c;
  const isNinja = ninjaOptions(c).some((o) => o.ninja === card.iid);
  const playable = c.opts.playable.has(card.iid);
  const cyclable = c.opts.cyclable.has(card.iid);
  const cycling = ix.mode.kind === 'cycle';
  const dim = cardsLocked || (ninjaPick(c) ? !isNinja : lootPick(c) ? false : cycling ? !cyclable : !playable);
  const glow =
    lootPick(c) ||
    (ninjaPick(c) && isNinja) ||
    (ix.mode.kind === 'ninjutsu' && ix.mode.ninja === card.iid) ||
    (cycling && cyclable) ||
    (game.phase === 'combat_block' && isInstantLike(card) && playable);
  const type = getDef(card.def).type;
  return { dim, glow, draggable: !cardsLocked && playable && type !== 'sorcery' && type !== 'instant' };
}

/** May this creature be dragged onto the enemy board to attack? Your ready creatures, in your own Main phase, nothing in the way. */
export function attackDraggable(ix: Interaction, c: Ctx, card: CardInstance, side: PlayerId): boolean {
  return (
    side === c.localId &&
    c.game.phase === 'main1' &&
    c.myTurnToAct &&
    !c.cardsLocked &&
    !c.game.pending &&
    ix.mode.kind !== 'castTarget' &&
    isCreature(card) &&
    canAttack(card)
  );
}

// ---- the machine ----

/** Cast a spell with its options: straight away when its effect needs no target, else wait for one. */
function startCast(s: Interaction, c: Ctx, iid: string, opts: CastOpts): Step {
  const card = c.game.players[c.localId].hand.find((h) => h.iid === iid);
  if (!card) return same(s);
  const eff = spellEffect(getDef(card.def), opts);
  if (eff && !needsTarget(eff)) return { state: s, effects: [{ kind: 'dispatch', action: { type: 'castSorcery', iid, ...opts } }] };
  return same(withMode(s, { kind: 'castTarget', iid, opts }));
}

/** The target is chosen: cast. A ward creature makes it dearer, which is said up front rather than failing. */
function castAt(s: Interaction, c: Ctx, target: Target): Step {
  if (s.mode.kind !== 'castTarget') return same(s);
  const { iid, opts } = s.mode;
  const me = c.game.players[c.localId];
  const card = me.hand.find((h) => h.iid === iid);
  if (!card) return same(s);
  const need = castCost(c.game, c.localId, getDef(card.def), { ...opts, target });
  if (need > availableMana(me)) return { state: s, effects: [say(`⚠ Ward: that costs ${need} mana`, 2200)] };
  return { state: idle(s), effects: [{ kind: 'dispatch', action: { type: 'castSorcery', iid, target, ...opts } }] };
}

function handTap(s: Interaction, c: Ctx, iid: string): Step {
  const me = c.game.players[c.localId];
  const card = me.hand.find((h) => h.iid === iid);
  if (!card) return same(s);

  if (ninjaPick(c)) {
    if (c.cardsLocked) return same(s);
    if (ninjaOptions(c).some((o) => o.ninja === iid)) {
      const picked = s.mode.kind === 'ninjutsu' && s.mode.ninja === iid;
      return same(withMode(s, picked ? { kind: 'idle' } : { kind: 'ninjutsu', ninja: iid }));
    }
    return { state: s, effects: [say('⚠ Pick a ninja you can pay for', 1800)] };
  }
  if (lootPick(c)) {
    return { state: s, effects: c.cardsLocked ? [] : [{ kind: 'dispatch', action: { type: 'resolveTrigger', target: iid } }] };
  }
  if (s.mode.kind === 'cycle') {
    // the next card you tap is cycled (if it can be); either way the mode ends
    const effects: Effect[] = !c.cardsLocked && c.opts.cyclable.has(iid) ? [{ kind: 'act', action: { type: 'cycle', iid } }] : [];
    return { state: idle(s), effects };
  }
  if (c.cardsLocked || !c.opts.playable.has(iid)) return same(s); // greyed / unplayable cards are fully disabled
  const def = getDef(card.def);
  if (def.type === 'land') return { state: s, effects: [{ kind: 'dispatch', action: { type: 'playLand', iid } }] };
  if (def.type === 'creature') return { state: s, effects: [{ kind: 'dispatch', action: { type: 'castCreature', iid } }] };
  if (def.type === 'equipment') return { state: s, effects: [{ kind: 'dispatch', action: { type: 'castEquipment', iid } }] };
  if (def.type === 'sorcery' || def.type === 'instant') {
    if (def.x || def.kicker || def.modes) return same(withMode(s, { kind: 'castOptions', iid })); // choose the options first
    return startCast(s, c, iid, {});
  }
  return same(s);
}

function creatureTap(s: Interaction, c: Ctx, iid: string, side: PlayerId): Step {
  if (c.cardsLocked) return same(s); // a phase banner is still playing
  const { game, localId, myTurnToAct } = c;
  const card = [...game.players.A.battlefield, ...game.players.B.battlefield].find((x) => x.iid === iid);
  if (!card) return same(s);
  const pending = game.pending;

  // An Edict is waiting on ME: only my own creatures can be sacrificed
  if (pending?.kind === 'sacrifice' && myTurnToAct) {
    return { state: s, effects: side === localId ? [{ kind: 'dispatch', action: { type: 'resolveTrigger', target: iid } }] : [] };
  }
  // The Ninjutsu window: an unblocked attacker of mine is swapped for the ninja picked from my hand
  if (pending?.kind === 'ninjutsu' && myTurnToAct) {
    if (s.mode.kind !== 'ninjutsu') return { state: s, effects: [say('⚠ Pick a ninja in your hand first', 1800)] };
    const ninja = s.mode.ninja;
    if (side === localId && ninjaOptions(c).some((o) => o.ninja === ninja && o.attacker === iid)) {
      return { state: idle(s), effects: [{ kind: 'dispatch', action: { type: 'ninjutsu', ninja, attacker: iid } }] };
    }
    return { state: s, effects: [say('⚠ Pick one of your UNBLOCKED attackers', 1800)] };
  }
  // Resolving a pending enter effect (Whipflash, a bounce) takes priority.
  if (pending?.kind === 'enter' && myTurnToAct) {
    if (iid === pending.source) return same(s);
    if (canTargetCreature(localId, card, side)) return { state: s, effects: [{ kind: 'dispatch', action: { type: 'resolveTrigger', target: iid } }] };
    return { state: s, effects: [say('⚠ That creature has hexproof', 2000)] };
  }
  // Equip mode: the equipment picked from my battlefield goes on this creature of mine
  if (s.mode.kind === 'equip') {
    const eq = s.mode.iid;
    const ok = side === localId && equipOpts(c).some((o) => o.equipment === eq && o.creature === iid);
    return { state: idle(s), effects: ok ? [{ kind: 'act', action: { type: 'equip', equipment: eq, creature: iid } }] : [] };
  }
  // Ability mode: the next creature of mine that can use its ability does; either way the mode ends
  if (s.mode.kind === 'ability') {
    const ok = side === localId && c.opts.activatable.has(iid);
    return { state: idle(s), effects: ok ? [{ kind: 'act', action: { type: 'activate', iid } }] : [] };
  }
  // Targeting a spell.
  if (s.mode.kind === 'castTarget') {
    if (!castTargetable(s, c, card)) return same(s); // e.g. Take Counter needs a tapped creature
    return castAt(s, c, { kind: 'creature', iid });
  }
  if (!myTurnToAct) return same(s);

  // Your own creature that cannot attack yet: refuse with the tired shake + tear.
  if (side === localId && card.summoningSick && (game.phase === 'main1' || game.phase === 'combat_attack')) {
    return { state: s, effects: [{ kind: 'deny', iid }] };
  }

  if (game.phase === 'combat_attack' && side === localId) {
    if (!isCreature(card) || !canAttack(card)) return same(s);
    const attackers = s.attackers.includes(iid) ? s.attackers.filter((a) => a !== iid) : [...s.attackers, iid];
    return same({ ...s, attackers });
  }
  if (game.phase === 'combat_block') {
    // All of the block-planning rules live in blockSelection.ts (pure, built on the engine's own canBlock). This only routes the tap.
    const sel = { blocks: s.blocks, pending: s.pending };
    const r = side === localId ? tapBlocker(sel, game, iid) : tapAttacker(sel, game, iid);
    const next = r.sel.blocks === s.blocks && r.sel.pending === s.pending ? s : { ...s, blocks: r.sel.blocks, pending: r.sel.pending };
    return { state: next, effects: r.hint ? [say(`⚠ ${r.hint}`, 2600)] : [] };
  }
  return same(s);
}

function situation(s: Interaction, c: Ctx): Step {
  const { game } = c;
  const auto = s.autoAttack;
  const picked =
    auto !== null &&
    game.phase === 'combat_attack' &&
    game.players[game.active].battlefield.some((x) => x.iid === auto && isCreature(x) && canAttack(x));
  // Only a spell waiting for its target is dropped; cycle / ability / equip / ninjutsu and an open options modal end through `sync`.
  const mode = s.mode.kind === 'castTarget' ? ({ kind: 'idle' } as Mode) : s.mode;
  return same({ mode, attackers: picked ? [auto] : [], blocks: {}, pending: null, autoAttack: null });
}

/** Drop whatever stopped being true because the game moved on. Returns the SAME state when nothing changed, so it is safe to run on every change. */
function sync(s: Interaction, c: Ctx): Step {
  const { game } = c;
  const m = s.mode;
  let next = s;
  const effects: Effect[] = [];
  if ((m.kind === 'cycle' || m.kind === 'ability') && (game.phase !== 'main1' || game.pending || !c.myTurnToAct)) next = idle(next);
  else if (m.kind === 'equip' && !c.opts.equippable.has(m.iid)) next = idle(next); // the pick stopped being possible (phase moved on, mana spent, equipment gone)
  else if (m.kind === 'ninjutsu' && !ninjaPick(c)) next = idle(next);
  else if (m.kind === 'castOptions' && (game.pending || !game.players[c.localId].hand.some((h) => h.iid === m.iid))) next = idle(next);

  // A planned block must stay true: an instant cast during the step can kill an attacker (or a blocker), leaving an
  // assignment the engine would reject. Drop it now and say so, instead of an error toast on Confirm.
  if (game.phase === 'combat_block') {
    const r = prune({ blocks: next.blocks, pending: next.pending }, game);
    if (r.sel.blocks !== next.blocks || r.sel.pending !== next.pending) next = { ...next, blocks: r.sel.blocks, pending: r.sel.pending };
    if (r.dropped) effects.push(say('🛡 A planned block was removed — that creature is gone', 2600));
  }
  return { state: next, effects };
}

export function step(s: Interaction, ev: Event, c: Ctx): Step {
  switch (ev.type) {
    case 'handTap':
      return handTap(s, c, ev.iid);
    case 'creatureTap':
      return creatureTap(s, c, ev.iid, ev.side);
    case 'faceTap':
      return playerTargetable(s, c) ? castAt(s, c, { kind: 'player', player: ev.side }) : same(s);
    case 'equipTap': {
      if (c.cardsLocked) return same(s);
      if (!c.opts.equippable.has(ev.iid)) return { state: s, effects: [say('⚠ Equip needs your main phase, the mana, and a creature to put it on', 2200)] };
      const toggled = s.mode.kind === 'equip' && s.mode.iid === ev.iid;
      return same(withMode(s, toggled ? { kind: 'idle' } : { kind: 'equip', iid: ev.iid }));
    }
    case 'castChosen': {
      if (s.mode.kind !== 'castOptions') return same(s);
      return startCast(idle(s), c, s.mode.iid, ev.opts);
    }
    case 'startCycle':
      return same(withMode(s, { kind: 'cycle' }));
    case 'startAbility':
      return same(withMode(s, { kind: 'ability' }));
    case 'cancelMode':
      return same(idle(s));
    case 'skipNinjutsu':
      return { state: idle(s), effects: [{ kind: 'dispatch', action: { type: 'skipNinjutsu' } }] };
    case 'confirmAttack':
      return { state: s, effects: [{ kind: 'act', action: { type: 'declareAttackers', attackers: [...s.attackers] } }] };
    case 'confirmBlocks':
      // A blocker is selected but not yet pointed at an attacker: don't silently let the attack through; nudge the player to finish (or cancel).
      if (s.pending) return { state: s, effects: [say('⚠ Tap an attacker for your selected blocker (or tap the blocker again to cancel)', 2600)] };
      return { state: s, effects: [{ kind: 'act', action: { type: 'declareBlockers', blocks: { ...s.blocks } } }] };
    case 'armAttack':
      return same({ ...s, autoAttack: ev.iid });
    case 'disarmAttack':
      return same(s.autoAttack === null ? s : { ...s, autoAttack: null });
    case 'situation':
      return situation(s, c);
    case 'sync':
      return sync(s, c);
  }
}
