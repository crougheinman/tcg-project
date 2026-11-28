import { getDef, isToken } from '../cards/cards';
import type { CardInstance, GameState, PlayerId } from './types';
import { opponentOf } from './types';
import { hasKeyword, isCreature, isLethal, staticBonus } from './rules';
import { applyEffect } from './effects';

// State-based actions: lethal damage and sacrifices, dies triggers, Undying, the life check, and the static abilities (Beast Blitz, Lords,
// Threshold, equipment) that feed back into them.

/**
 * Static abilities (Beast Blitz, Lords, Threshold): every creature's bonus is rebuilt from scratch from what is on the battlefield now
 * (`staticBonus`), so it is idempotent and stacks without bookkeeping. Returns whether anything changed.
 */
export function recomputeStatics(s: GameState): boolean {
  let changed = false;
  for (const pid of ['A', 'B'] as PlayerId[]) {
    const p = s.players[pid];
    // an equipment whose creature is no longer on this battlefield is unattached (the creature died, was bounced or exiled)
    for (const e of p.battlefield) {
      if (e.attachedTo && !p.battlefield.some((x) => x.iid === e.attachedTo && isCreature(x))) {
        e.attachedTo = undefined;
        changed = true;
      }
    }
    for (const c of p.battlefield) {
      if (!isCreature(c)) continue;
      const b = staticBonus(p, c);
      const gk = b.keywords.length ? b.keywords : undefined;
      if ((c.auraP ?? 0) !== b.power || (c.auraT ?? 0) !== b.toughness || c.blitz !== b.blitz || (c.grantedKw ?? []).join() !== (gk ?? []).join()) {
        c.auraP = b.power;
        c.auraT = b.toughness;
        c.blitz = b.blitz;
        c.grantedKw = gk;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Deaths and static abilities feed each other: a lord dying takes its bonus away (which can kill a creature it was keeping alive), a death
 * trigger can make a creature that a static lifts. Settle both until nothing moves (the cap is a safety net).
 */
export function settle(s: GameState): void {
  recomputeStatics(s); // first, so a creature a static is keeping alive is not judged without it
  for (let i = 0; i < 8; i++) {
    checkDeaths(s);
    if (!recomputeStatics(s)) break;
  }
}

/** Resolves lethal damage and sacrifices; returns the iids of everything that died this call (an Undying creature is in it even though it came back). */
export function checkDeaths(s: GameState): Set<string> {
  const gone = new Set<string>();
  // Dies triggers can change the board (a token appears), so deaths are processed in rounds until the
  // board is stable. The cap is a safety net: today's triggers cannot kill anything, so it never binds.
  for (let round = 0; round < 8; round++) {
    const fallen: CardInstance[] = [];
    // Simultaneous deaths resolve in a fixed order: the active player's creatures first, then the
    // other player's, each in battlefield order (the order the engine, the log and replays all agree on).
    for (const pid of [s.active, opponentOf(s.active)] as PlayerId[]) {
      const p = s.players[pid];
      const dead = p.battlefield.filter((c) => isCreature(c) && (isLethal(c) || c.doomed));
      if (!dead.length) continue;
      p.battlefield = p.battlefield.filter((c) => !dead.includes(c));
      for (const c of dead) {
        gone.add(c.iid);
        fallen.push(c);
        c.tapped = false;
        c.damage = 0;
        c.buffP = 0;
        c.buffT = 0;
        c.tempP = 0;
        c.tempT = 0;
        c.auraP = 0;
        c.auraT = 0;
        c.blitz = false;
        c.doomed = false;
        c.summoningSick = true;
        for (const pid2 of ['A', 'B'] as PlayerId[]) for (const e of s.players[pid2].battlefield) if (e.attachedTo === c.iid) e.attachedTo = undefined; // its equipment falls off (what it granted is cleared below, after Undying has looked at it)
        // A token that dies simply ceases to exist. It is not a card, so it must not
        // pad the graveyard (the count, the viewer and the result screen all read it).
        // An unearthed creature is exiled instead of going to the graveyard.
        if (c.unearthed) {
          c.unearthed = false;
          (s.players[c.owner].exile ??= []).push(c);
        } else if (!isToken(c.def)) s.players[c.owner].graveyard.push(c);
        s.log.push(`${getDef(c.def).name} dies`);
        const skill = getDef(c.def).static?.mark === 'blitz' ? getDef(c.def).skill : undefined;
        if (skill && !p.battlefield.some((x) => getDef(x.def).static?.mark === 'blitz')) s.log.push(`${skill} fades.`);
      }
    }
    if (!fallen.length) break;
    s.diedThisTurn = true; // Morbid: a creature has died this turn
    // Dies triggers (tokens trigger too: they die like any creature, they just leave no card behind).
    for (const c of fallen) {
      const trig = getDef(c.def).onDeath;
      if (!trig) continue;
      s.log.push(`✦ ${getDef(c.def).name} — last breath`);
      applyEffect(s, c.owner, trig, { kind: 'player', player: opponentOf(c.owner) });
    }
    // Undying: a creature that died WITHOUT its counter comes back with a +1/+1 counter (once), after its dies trigger. It is a new arrival: summoning sick.
    for (const c of fallen) {
      const wasRevived = !!c.revived;
      c.revived = false;
      const undying = hasKeyword(c, 'undying'); // (last known information: a granted Undying counts)
      c.grantedKw = undefined;
      if (!undying || wasRevived || s.players[c.owner].exile?.some((x) => x.iid === c.iid)) continue;
      const side = s.players[c.owner];
      const gi = side.graveyard.findIndex((x) => x.iid === c.iid);
      if (gi >= 0) side.graveyard.splice(gi, 1); // (a token never reached the graveyard)
      c.revived = true;
      c.buffP = 1;
      c.buffT = 1;
      c.summoningSick = true;
      side.battlefield.push(c);
      s.log.push(`${getDef(c.def).name} rises again (Undying)`);
    }
  }
  // Combat bookkeeping may only name creatures that are still in play. An instant cast
  // during the block step can kill an attacker; leaving it listed made the defender's
  // planned block against it unconfirmable ("attacker no longer in play").
  if (gone.size && s.combat) {
    s.combat.attackers = s.combat.attackers.filter((iid) => !gone.has(iid));
    for (const [blocker, attacker] of Object.entries(s.combat.blocks)) {
      if (gone.has(blocker) || gone.has(attacker)) delete s.combat.blocks[blocker];
    }
  }
  const aDead = s.players.A.life <= 0;
  const bDead = s.players.B.life <= 0;
  if (aDead && bDead) s.winner = 'draw';
  else if (aDead) s.winner = 'B';
  else if (bDead) s.winner = 'A';
  return gone;
}
