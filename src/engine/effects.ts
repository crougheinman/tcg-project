import { getDef, isToken } from '../cards/cards';
import type { CardDef, CardInstance, Effect, GameState, PlayerId, Target } from './types';
import { opponentOf } from './types';
import { nextRandom } from './rng';
import { findCreature, hasKeyword, isCreature, isLand, markDamage, power, toughness } from './rules';
import { detachFrom, drawCard, makeToken } from './zones';

// What a card's effect DOES to the game: `applyEffect` is the one switch over `Effect`, and the small triggers that call it (landfall,
// a spell-count bonus, a sacrifice). Nothing here decides who may do what; that is `validateAction`.

export function applyEffect(s: GameState, controller: PlayerId, effect: Effect, target?: Target): void {
  switch (effect.type) {
    case 'damage': {
      if (target?.kind === 'player') {
        s.players[target.player].life -= effect.amount;
      } else if (target?.kind === 'creature') {
        const found = findCreature(s, target.iid);
        if (found) found.card.damage += effect.amount;
      }
      break;
    }
    case 'draw': {
      for (let i = 0; i < effect.amount; i++) drawCard(s, controller);
      break;
    }
    case 'rally': {
      // every creature the controller has NOW gets +P/+T until end of turn (a creature that enters later does not)
      for (const c of s.players[controller].battlefield) {
        if (!isCreature(c)) continue;
        c.tempP = (c.tempP ?? 0) + effect.power;
        c.tempT = (c.tempT ?? 0) + effect.toughness;
      }
      s.log.push(`✦ ${controller}'s creatures get +${effect.power}/+${effect.toughness} until end of turn`);
      break;
    }
    case 'bounce': {
      if (target?.kind !== 'creature') break;
      const found = findCreature(s, target.iid);
      if (!found) break;
      const c = found.card;
      const side = s.players[found.controller];
      side.battlefield = side.battlefield.filter((x) => x.iid !== c.iid);
      // it leaves play like a dead creature does: every buff, mark and aura is gone, and it is summoning sick if recast
      c.tapped = false; c.damage = 0; c.buffP = 0; c.buffT = 0; c.tempP = 0; c.tempT = 0; c.auraP = 0; c.auraT = 0; c.blitz = false; c.revived = false; c.unearthed = false; c.summoningSick = true;
      detachFrom(s, c);
      if (!isToken(c.def)) s.players[c.owner].hand.push(c); // a token just ceases to exist
      // it is no longer attacking or blocking
      if (s.combat) {
        s.combat.attackers = s.combat.attackers.filter((iid) => iid !== c.iid);
        for (const [blk, atk] of Object.entries(s.combat.blocks)) if (blk === c.iid || atk === c.iid) delete s.combat.blocks[blk];
      }
      s.log.push(`${getDef(c.def).name} is returned to ${isToken(c.def) ? 'nowhere (a token)' : "its owner's hand"}`);
      break;
    }
    case 'scry': {
      const p = s.players[controller];
      const n = Math.min(effect.amount, p.library.length);
      if (s.pending || n <= 0) break; // (a decision is already waiting, or there is nothing to look at)
      s.pending = { kind: 'scry', source: '', def: '', controller, left: n, seen: 0 };
      s.log.push(`${controller} scries ${n}`);
      break;
    }
    case 'loot': {
      drawCard(s, controller);
      if (s.winner || s.pending || s.players[controller].hand.length === 0) break;
      s.pending = { kind: 'discard', source: '', def: '', controller, left: 1 };
      s.log.push(`${controller} loots`);
      break;
    }
    case 'bite': {
      // The controller's creature with the greatest power (the first on the battlefield wins a tie) deals damage equal to its power to the target.
      if (target?.kind !== 'creature') break;
      const biters = s.players[controller].battlefield.filter(isCreature);
      const victim = findCreature(s, target.iid);
      if (!biters.length || !victim) break;
      const biter = biters.reduce((best, c) => (power(c) > power(best) ? c : best));
      markDamage(biter, victim.card, power(biter)); // (a deathtouch biter kills it)
      s.log.push(`${getDef(biter.def).name} bites ${getDef(victim.card.def).name} for ${power(biter)}`);
      break;
    }
    case 'edict': {
      const victimId = opponentOf(controller);
      const theirs = s.players[victimId].battlefield.filter(isCreature);
      if (theirs.length === 0) s.log.push(`${victimId} has no creature to sacrifice`);
      else if (theirs.length === 1) sacrifice(s, victimId, theirs[0]); // nothing to choose
      else {
        // the VICTIM chooses, so the decision is theirs: `actorOf` hands the turn to them until they pick
        s.pending = { kind: 'sacrifice', source: '', def: '', controller: victimId };
        s.log.push(`✦ ${victimId} must sacrifice a creature`);
      }
      break;
    }
    case 'buff': {
      if (target?.kind === 'creature') {
        const found = findCreature(s, target.iid);
        if (found) {
          found.card.buffP += effect.power;
          found.card.buffT += effect.toughness;
        }
      }
      break;
    }
    case 'heal': {
      s.players[controller].life += effect.amount;
      break;
    }
    case 'mana': {
      const p = s.players[controller];
      p.pool = (p.pool ?? 0) + effect.amount;
      s.log.push(`${controller} adds ${effect.amount} mana`);
      break;
    }
    case 'ramp': {
      const p = s.players[controller];
      let moved = 0;
      for (let i = p.hand.length - 1; i >= 0 && moved < effect.amount; i--) {
        if (isLand(p.hand[i])) {
          const land = p.hand.splice(i, 1)[0];
          land.tapped = false;
          p.battlefield.push(land);
          moved++;
        }
      }
      if (moved) s.log.push(`${controller} ramps ${moved} land${moved > 1 ? 's' : ''}`);
      for (let i = 0; i < moved; i++) landfall(s, controller); // each land that entered
      break;
    }
    case 'token': {
      const p = s.players[controller];
      for (let i = 0; i < effect.count; i++) p.battlefield.push(makeToken(s, effect.token, controller));
      s.log.push(`${controller} creates ${effect.count} ${getDef(effect.token).name}`);
      break;
    }
    case 'tapAll': {
      const enemy = s.players[opponentOf(controller)];
      let n = 0;
      for (const c of enemy.battlefield) {
        if (isCreature(c) && !c.tapped && toughness(c) <= effect.maxToughness) {
          c.tapped = true;
          n++;
        }
      }
      s.log.push(`${controller} topples ${n} creature${n === 1 ? '' : 's'}`);
      break;
    }
    case 'discard': {
      // The opponent discards at random. The pick comes from the game's own rng, so it is deterministic.
      const victimId = opponentOf(controller);
      const victim = s.players[victimId];
      for (let i = 0; i < effect.amount && victim.hand.length > 0; i++) {
        const [r, next] = nextRandom(s.rngState);
        s.rngState = next;
        const gone = victim.hand.splice(Math.floor(r * victim.hand.length), 1)[0];
        victim.graveyard.push(gone);
        s.log.push(`${victimId} discards ${getDef(gone.def).name}`);
      }
      break;
    }
    case 'recall': {
      const p = s.players[controller];
      let idx = -1;
      for (let i = p.graveyard.length - 1; i >= 0; i--) {
        if (isCreature(p.graveyard[i])) {
          idx = i;
          break;
        }
      }
      if (idx < 0) {
        s.log.push(`${controller} finds no creature to return`);
      } else {
        const back = p.graveyard.splice(idx, 1)[0];
        p.hand.push(back);
        s.log.push(`${controller} returns ${getDef(back.def).name} to hand`);
      }
      break;
    }
    case 'destroy': {
      if (target?.kind === 'creature') {
        const found = findCreature(s, target.iid);
        if (found) {
          if (hasKeyword(found.card, 'indestructible')) {
            s.log.push(`${getDef(found.card.def).name} is indestructible`); // destroy does nothing to it
          } else {
            found.card.damage += 9999; // lethal -> checkDeaths removes it (+ destroy VFX)
            s.log.push(`${getDef(found.card.def).name} is destroyed`);
          }
        }
      }
      break;
    }
  }
}

/** Sacrifice: marked for the next death check, which kills it even if it is indestructible. */
export function sacrifice(s: GameState, pid: PlayerId, c: CardInstance): void {
  c.doomed = true;
  s.log.push(`${pid} sacrifices ${getDef(c.def).name}`);
}

/** Landfall: each creature its controller has with a landTrigger resolves it, once per land that entered. */
export function landfall(s: GameState, pid: PlayerId): void {
  for (const c of [...s.players[pid].battlefield]) {
    const trig = isCreature(c) ? getDef(c.def).landTrigger : undefined;
    if (!trig) continue;
    s.log.push(`✦ ${getDef(c.def).name} — landfall`);
    applyEffect(s, pid, trig, { kind: 'player', player: opponentOf(pid) });
  }
}

/** One more spell cast by `pid` this turn (creature spells count). Read by second-spell bonuses. */
export function countSpell(s: GameState, pid: PlayerId): void {
  s.spellsThisTurn ??= { A: 0, B: 0 };
  s.spellsThisTurn[pid] += 1;
}

/** A card's conditional bonus: Morbid (a creature has died this turn) or second spell (the caster's 2nd or later this turn). */
export function resolveBonus(s: GameState, pid: PlayerId, def: CardDef): void {
  const b = def.bonus;
  if (!b) return;
  const holds = b.when === 'morbid' ? !!s.diedThisTurn : (s.spellsThisTurn?.[pid] ?? 0) >= 2;
  if (!holds) return;
  s.log.push(`✦ ${def.name} — ${b.when === 'morbid' ? 'morbid' : 'second spell'}`);
  applyEffect(s, pid, b.effect, { kind: 'player', player: opponentOf(pid) });
}
