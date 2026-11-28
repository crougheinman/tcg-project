import { getDef, isToken } from '../cards/cards';
import type { Action, GameState, PlayerId } from './types';
import { needsCreatureChoice, opponentOf } from './types';
import { shuffle } from './rng';
import { OPENING_HAND } from './state';
import {
  actorOf,
  availableMana,
  blitzCue,
  canTargetCreature,
  castCost,
  ninjutsuOptions,
  spellEffect,
  findCreature,
  hasKeyword,
  isCreature,
  isLand,
  validateAction,
} from './rules';
import { detachFrom, moveFromHand, name, payMana, takeFromGraveyard, takeFromHand } from './zones';
import { applyEffect, countSpell, landfall, resolveBonus, sacrifice } from './effects';
import { recomputeStatics, settle } from './deaths';
import { attackTriggers, beginTurn, resolveCombat, toEnd } from './combat';

/**
 * The one rule: apply an action to a state, return the next state.
 * Pure — never mutates the input. Validates first, so illegal (e.g. networked)
 * actions throw instead of corrupting state.
 */
export function applyAction(state: GameState, action: Action): GameState {
  if (state.winner) return state;
  validateAction(state, action);
  const s: GameState = structuredClone(state);
  const active = s.players[s.active];

  switch (action.type) {
    case 'playLand': {
      moveFromHand(active, action.iid, active.battlefield);
      active.landPlayedThisTurn = true;
      s.log.push(`${s.active} plays ${name(action.iid, s)}`);
      landfall(s, s.active);
      break;
    }
    case 'castCreature': {
      // Whoever may act now casts it: the active player, or the defender when a flash creature
      // is cast in the block step.
      const casterId = actorOf(state);
      const caster = s.players[casterId];
      const c = takeFromHand(caster, action.iid);
      const def = getDef(c.def);
      payMana(caster, def.cost);
      const blitz = blitzCue(caster, c); // Kunoichi + a beast together because of this cast (read before it enters)
      c.tapped = false;
      c.damage = 0;
      c.summoningSick = !hasKeyword(c, 'haste');
      caster.battlefield.push(c);
      s.log.push(`${casterId} casts ${def.name}`);
      countSpell(s, casterId);
      const skill = def.skill ?? def.name;
      if (def.onEnter) {
        if (needsCreatureChoice(def.onEnter)) {
          // there must be something it may target (hexproof creatures of the opponent are not)
          const targetable = (['A', 'B'] as PlayerId[]).some((pid) => s.players[pid].battlefield.some((x) => isCreature(x) && x.iid !== c.iid && canTargetCreature(casterId, x, pid)));
          if (targetable) {
            s.pending = { kind: 'enter', source: c.iid, def: c.def, controller: casterId };
            s.log.push(`✦ ${skill}! Choose a creature.`);
          } else {
            s.log.push(`${skill} fizzles — no target.`);
          }
        } else {
          s.log.push(`✦ ${skill}`);
          applyEffect(s, casterId, def.onEnter, { kind: 'player', player: opponentOf(casterId) });
        }
      } else if (def.skill && def.skill !== 'Beast Blitz') {
        s.log.push(`✦ ${def.skill} activated!`); // a static skill: it simply switches on
      }
      // Beast Blitz announces itself only when Kunoichi and a beast meet, whichever arrives second.
      if (blitz) s.log.push('✦ Beast Blitz activated!');
      resolveBonus(s, casterId, def);
      if (s.pending && !s.pending.def) s.pending.def = def.id; // an Edict on entering: name the card behind the choice
      break;
    }
    case 'keepHand': {
      const m = s.mulligan!;
      const took = m.taken[m.deciding];
      s.log.push(`${m.deciding} keeps ${took ? `${OPENING_HAND - took} cards` : 'their hand'}`);
      if (m.deciding === 'A') {
        m.deciding = 'B';
      } else {
        s.phase = 'main1'; // both have decided: the game begins on A's turn
        s.mulligan = null;
        s.log.push('The game begins. A is on the play.');
      }
      break;
    }
    case 'mulligan': {
      const m = s.mulligan!;
      const pid = m.deciding;
      const p = s.players[pid];
      m.taken[pid] += 1;
      const [mixed, next] = shuffle([...p.hand, ...p.library], s.rngState); // hand back into the deck, reshuffled
      s.rngState = next;
      const size = OPENING_HAND - m.taken[pid];
      p.hand = mixed.slice(0, size);
      p.library = mixed.slice(size);
      s.log.push(`${pid} takes a mulligan: ${size} cards`);
      break;
    }
    case 'resolveTrigger': {
      const pend = s.pending!;
      if (pend.kind === 'discard') {
        // Loot: the chosen card goes from the controller's hand to their graveyard. (Logged as "loots away", not "discards": that line is Rot's show.)
        const owner = s.players[pend.controller];
        const card = takeFromHand(owner, action.target);
        owner.graveyard.push(card);
        s.log.push(`${pend.controller} loots away ${getDef(card.def).name}`);
        s.pending = null;
        break;
      }
      if (pend.kind === 'sacrifice') {
        // Edict: the victim's chosen creature is sacrificed (it dies even if indestructible)
        const victim = findCreature(s, action.target)!;
        sacrifice(s, pend.controller, victim.card);
        s.pending = null;
        break;
      }
      const def = getDef(pend.def);
      const found = findCreature(s, action.target);
      if (found && def.onEnter) {
        applyEffect(s, pend.controller, def.onEnter, { kind: 'creature', iid: action.target });
        if (def.onEnter.type === 'damage') {
          s.log.push(`${def.skill ?? def.name} hits ${getDef(found.card.def).name} for ${def.onEnter.amount}`);
        }
      }
      s.pending = null;
      break;
    }
    case 'scry': {
      // Scry: decide the next unseen card of the top N. Bottom: it goes to the end of the library. Top: it stays, and the next card is looked at.
      const pend = s.pending!;
      const lib = s.players[pend.controller].library;
      const seen = pend.seen ?? 0;
      if (action.bottom) {
        lib.push(lib.splice(seen, 1)[0]);
        s.log.push(`${pend.controller} puts a card on the bottom`);
      } else {
        pend.seen = seen + 1;
        s.log.push(`${pend.controller} keeps a card on top`);
      }
      pend.left = (pend.left ?? 1) - 1;
      if (pend.left <= 0) s.pending = null;
      break;
    }
    case 'castSorcery': {
      // Handles both sorceries and instants. Instants can be cast off-turn by the
      // defender during combat_block, so the caster is derived from the phase (same
      // model as blocking) rather than always being the active player.
      const casterId = s.phase === 'combat_block' ? opponentOf(s.active) : s.active;
      const caster = s.players[casterId];
      // Flashback: a spell not in hand is cast from the graveyard for its flashback cost, then exiled.
      const fromGrave = !caster.hand.some((x) => x.iid === action.iid);
      const c = fromGrave ? takeFromGraveyard(caster, action.iid) : takeFromHand(caster, action.iid);
      const def = getDef(c.def);
      payMana(caster, castCost(state, casterId, def, action, fromGrave)); // (state, not s: the ward of the target is read before anything moves)
      if (fromGrave) (caster.exile ??= []).push(c);
      else caster.graveyard.push(c);
      s.log.push(`${casterId} casts ${def.name}${fromGrave ? ' (flashback)' : ''}${action.kicked ? ' (kicked)' : ''}${action.x !== undefined ? ` (X=${action.x})` : ''}`);
      countSpell(s, casterId);
      const blitz = blitzCue(caster, c); // a token spell (Call Wolves) making beasts next to Kunoichi
      applyEffect(s, casterId, spellEffect(def, action)!, action.target);
      if (action.kicked && def.kicker) applyEffect(s, casterId, def.kicker.effect, { kind: 'player', player: opponentOf(casterId) }); // the kicker's extra effect
      if (blitz) s.log.push('✦ Beast Blitz activated!');
      resolveBonus(s, casterId, def);
      if (s.pending && !s.pending.def) s.pending.def = def.id; // an Edict spell: name the card behind the choice
      // Creatures that trigger when their controller casts a spell. By default they
      // fire only on sorceries (e.g. Pyre Adept, Plague Priest); a creature flagged
      // `spellTriggerInstant` (e.g. Grave Necromancer) also fires on instants.
      for (const cr of caster.battlefield) {
        const crDef = getDef(cr.def);
        if (!crDef.spellTrigger) continue;
        if (def.type === 'instant' && !crDef.spellTriggerInstant) continue;
        s.log.push(`✦ ${crDef.name} triggers`);
        applyEffect(s, casterId, crDef.spellTrigger, { kind: 'player', player: opponentOf(casterId) });
      }
      // Prowess: +1/+1 until end of turn for each such creature, on any spell (sorcery or instant).
      for (const cr of caster.battlefield) {
        if (!isCreature(cr) || !hasKeyword(cr, 'prowess')) continue;
        cr.tempP = (cr.tempP ?? 0) + 1;
        cr.tempT = (cr.tempT ?? 0) + 1;
        s.log.push(`✦ ${getDef(cr.def).name} — prowess`);
      }
      break;
    }
    case 'declareAttackers': {
      for (const iid of action.attackers) {
        const c = active.battlefield.find((x) => x.iid === iid)!;
        if (!hasKeyword(c, 'vigilance')) c.tapped = true; // vigilance: attacking does not tap
      }
      s.combat = { attackers: [...action.attackers], blocks: {} };
      if (action.attackers.length === 0) toEnd(s);
      else {
        s.phase = 'combat_block';
        s.log.push(`${s.active} attacks with ${action.attackers.length}`);
        attackTriggers(s, action.attackers);
      }
      break;
    }
    case 'declareBlockers': {
      s.combat = { attackers: s.combat?.attackers ?? [], blocks: { ...action.blocks } };
      // Bushido: a creature that blocks, or is blocked, gets +1/+1 until end of turn (before damage)
      for (const [blk, atk] of Object.entries(s.combat.blocks)) {
        for (const iid of [blk, atk]) {
          const c = findCreature(s, iid)?.card;
          if (c && hasKeyword(c, 'bushido')) {
            c.tempP = (c.tempP ?? 0) + 1;
            c.tempT = (c.tempT ?? 0) + 1;
            s.log.push(`${getDef(c.def).name} — bushido`);
          }
        }
      }
      // Ninjutsu: if the attacker could swap a ninja in for an unblocked attacker, combat PAUSES here for their answer (and only then, so a game with no ninja in hand plays exactly as before)
      if (ninjutsuOptions(s).length) {
        s.pending = { kind: 'ninjutsu', source: '', def: '', controller: s.active };
        s.log.push('✦ Ninjutsu window');
        break;
      }
      resolveCombat(s);
      break;
    }
    case 'castEquipment': {
      // An equipment enters the battlefield unattached. It counts as a spell for the per-turn counters, but it is not a creature (no summoning sickness, no enter effect).
      const c = takeFromHand(active, action.iid);
      const d = getDef(c.def);
      payMana(active, d.cost);
      c.tapped = false;
      c.attachedTo = undefined;
      active.battlefield.push(c);
      s.log.push(`${s.active} casts ${d.name}`);
      countSpell(s, s.active);
      break;
    }
    case 'equip': {
      const e = active.battlefield.find((x) => x.iid === action.equipment)!;
      payMana(active, getDef(e.def).equip!.cost);
      e.attachedTo = action.creature;
      const target = active.battlefield.find((x) => x.iid === action.creature)!;
      s.log.push(`✦ ${getDef(e.def).name} — equipped to ${getDef(target.def).name}`);
      break;
    }
    case 'skipNinjutsu': {
      s.pending = null;
      resolveCombat(s);
      break;
    }
    case 'ninjutsu': {
      // The ninja comes from hand into combat, tapped and attacking, in place of an unblocked attacker, which returns to its owner's hand (a bounce: no death, buffs gone).
      const ninja = takeFromHand(active, action.ninja);
      const d = getDef(ninja.def);
      payMana(active, d.ninjutsu!);
      const atk = active.battlefield.find((c) => c.iid === action.attacker)!;
      active.battlefield = active.battlefield.filter((c) => c.iid !== atk.iid);
      atk.tapped = false; atk.damage = 0; atk.buffP = 0; atk.buffT = 0; atk.tempP = 0; atk.tempT = 0; atk.auraP = 0; atk.auraT = 0; atk.blitz = false; atk.revived = false; atk.unearthed = false; atk.summoningSick = true;
      detachFrom(s, atk);
      if (!isToken(atk.def)) s.players[atk.owner].hand.push(atk); // a token just ceases to exist
      ninja.tapped = true;
      ninja.damage = 0;
      ninja.summoningSick = true;
      active.battlefield.push(ninja);
      s.combat = { attackers: (s.combat?.attackers ?? []).map((i) => (i === atk.iid ? ninja.iid : i)), blocks: s.combat?.blocks ?? {} };
      s.pending = null;
      s.log.push(`✦ ${d.name} — ninjutsu (${getDef(atk.def).name} returns to hand)`);
      recomputeStatics(s); // the ninja has just arrived: its bonuses (and the loss of the returned attacker's) count in THIS combat's damage
      resolveCombat(s);
      break;
    }
    case 'unearth': {
      // Unearth: it comes back from the graveyard with haste for its unearth cost; it is not a cast (no spell triggers, no enter effects) and it is exiled at the end step or if it would die.
      const c = takeFromGraveyard(active, action.iid);
      const d = getDef(c.def);
      payMana(active, d.unearth!);
      c.tapped = false;
      c.damage = 0;
      c.summoningSick = false; // haste for the turn
      c.unearthed = true;
      active.battlefield.push(c);
      s.log.push(`${s.active} unearths ${d.name}`);
      break;
    }
    case 'activate': {
      // An activated ability: pay the cost (tap, mana), then its untargeted effect resolves at once. It is not a cast: no spell triggers, no spell count.
      const c = active.battlefield.find((x) => x.iid === action.iid)!;
      const d = getDef(c.def);
      const ab = d.activated!;
      if (ab.cost.mana) payMana(active, ab.cost.mana);
      if (ab.cost.tap) c.tapped = true;
      s.log.push(`✦ ${d.name} — ability`);
      applyEffect(s, s.active, ab.effect, { kind: 'player', player: opponentOf(s.active) });
      break;
    }
    case 'cycle': {
      // Cycling: pay its cycling cost, discard it from hand, draw a card (it is a discard you choose, not a cast: no spell triggers)
      const c = takeFromHand(active, action.iid);
      const d = getDef(c.def);
      payMana(active, d.cycling!);
      active.graveyard.push(c);
      s.log.push(`${s.active} cycles ${d.name}`);
      applyEffect(s, s.active, { type: 'draw', amount: 1 });
      break;
    }
    case 'advance': {
      if (s.phase === 'main1') {
        s.combat = { attackers: [], blocks: {} };
        s.phase = 'combat_attack';
      } else if (s.phase === 'combat_attack') {
        toEnd(s);
      } else if (s.phase === 'end') {
        beginTurn(s, opponentOf(s.active));
      }
      break;
    }
  }

  if (s.phase !== state.phase) for (const pid of ['A', 'B'] as PlayerId[]) s.players[pid].pool = 0; // floating mana empties with the phase
  settle(s); // deaths and static abilities (Beast Blitz, Lords, Threshold) until stable
  return s;
}

// re-export for convenience
export { isLand, isCreature, availableMana };
