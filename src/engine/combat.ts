import { getDef } from '../cards/cards';
import type { GameState, PlayerId } from './types';
import { opponentOf } from './types';
import { findCreature, hasKeyword, isCreature, markDamage, power, splitDamage, strikesIn } from './rules';
import { applyEffect } from './effects';
import { checkDeaths } from './deaths';
import { detachFrom, drawCard } from './zones';

// The turn's structure: attack triggers, resolving combat damage (first strike in two steps), the end step's cleanup and the start of the
// next turn.

export function resolveCombat(s: GameState): void {
  const combat = s.combat!;
  // Snapshot what actually happened so the UI can animate/announce it — `combat`
  // itself is cleared by toEnd() below, and blocks never persist in `combat_block`.
  s.lastCombat = { attackers: [...combat.attackers], blocks: { ...combat.blocks } };
  const defenderId = opponentOf(s.active);
  const defender = s.players[defenderId];
  // 1:1 blocking (validated). Taken BEFORE damage: deaths between the two steps prune
  // `s.combat`, but an attacker whose blocker died is still a *blocked* attacker.
  const attackers = [...combat.attackers];
  const blockerOf: Record<string, string> = {};
  for (const [blk, atk] of Object.entries(combat.blocks)) blockerOf[atk] = blk;

  const died = new Set<string>(); // everything that died in the first step
  for (const step of [1, 2] as const) {
    for (const atkIid of attackers) {
      const atk = findCreature(s, atkIid)?.card;
      if (!atk || died.has(atkIid)) continue; // died in an earlier step (or was removed before damage); an Undying creature that came back is a new arrival and takes no further part
      const blkIid = blockerOf[atkIid];
      const blk = blkIid && !died.has(blkIid) ? (findCreature(s, blkIid)?.card ?? null) : null;

      if (strikesIn(atk, step)) {
        const { toBlocker, toFace } = splitDamage(atk, blk, !!blkIid);
        if (blk) markDamage(atk, blk, toBlocker);
        defender.life -= toFace;
        if (hasKeyword(atk, 'lifelink')) s.players[s.active].life += toBlocker + toFace;
      }
      if (blk && strikesIn(blk, step)) {
        markDamage(blk, atk, power(blk));
        if (hasKeyword(blk, 'lifelink')) defender.life += power(blk);
      }
    }
    for (const iid of checkDeaths(s)) died.add(iid); // lethal damage resolves between the steps (first strike), and before cleanup
    if (s.winner) break;
  }
  toEnd(s);
}

/** Enter the end step: combat over, marked damage wears off (cleanup). */
export function toEnd(s: GameState): void {
  s.combat = null;
  for (const pid of ['A', 'B'] as PlayerId[]) {
    const side = s.players[pid];
    for (const c of side.battlefield) c.damage = 0;
    // Unearth: at the end step the creature is exiled (it leaves quietly: no death, no triggers)
    const gone = side.battlefield.filter((c) => c.unearthed);
    if (gone.length) {
      side.battlefield = side.battlefield.filter((c) => !c.unearthed);
      for (const c of gone) {
        c.unearthed = false; c.buffP = 0; c.buffT = 0; c.tempP = 0; c.tempT = 0; c.auraP = 0; c.auraT = 0; c.blitz = false; c.tapped = false; c.damage = 0;
        detachFrom(s, c);
        (s.players[c.owner].exile ??= []).push(c);
        s.log.push(`${getDef(c.def).name} is exiled`);
      }
    }
  }
  s.phase = 'end';
}

export function beginTurn(s: GameState, next: PlayerId): void {
  s.active = next;
  s.turn += 1;
  s.diedThisTurn = false; // per-turn counters for Morbid and second-spell bonuses
  s.spellsThisTurn = { A: 0, B: 0 };
  const p = s.players[next];
  for (const c of p.battlefield) {
    c.tapped = false;
    c.summoningSick = false;
  }
  // "Until end of turn" buffs (prowess) end as the next turn begins, for both players' creatures.
  for (const pid of ['A', 'B'] as PlayerId[]) {
    for (const c of s.players[pid].battlefield) {
      if (c.tempP || c.tempT) {
        c.tempP = 0;
        c.tempT = 0;
      }
    }
  }
  p.landPlayedThisTurn = false;
  s.phase = 'main1';
  drawCard(s, next);
  s.log.push(`Turn ${s.turn}: ${next}'s turn`);
}

/**
 * Attack triggers, in the order the attackers were declared: Battle cry (each OTHER attacker gets +1/+0), Exalted (a creature
 * attacking alone gets +1/+1 for each exalted creature its controller has, attacking or not) and onAttack effects. All
 * "until end of turn" (tempP / tempT), so they are in place before blocks are declared.
 */
export function attackTriggers(s: GameState, attackers: string[]): void {
  const mine = s.players[s.active].battlefield;
  const atk = attackers.map((iid) => mine.find((c) => c.iid === iid)!).filter(Boolean);
  for (const c of atk) {
    if (!hasKeyword(c, 'battleCry')) continue;
    s.log.push(`✦ ${getDef(c.def).name} — battle cry`);
    for (const o of atk) {
      if (o.iid === c.iid) continue;
      o.tempP = (o.tempP ?? 0) + 1;
    }
  }
  if (atk.length === 1) {
    const n = mine.filter((c) => isCreature(c) && hasKeyword(c, 'exalted')).length;
    if (n > 0) {
      atk[0].tempP = (atk[0].tempP ?? 0) + n;
      atk[0].tempT = (atk[0].tempT ?? 0) + n;
      s.log.push(`✦ Exalted — ${getDef(atk[0].def).name} attacks alone: +${n}/+${n}`);
    }
  }
  for (const c of atk) {
    const trig = getDef(c.def).onAttack;
    if (!trig) continue;
    s.log.push(`✦ ${getDef(c.def).name} — attack trigger`);
    applyEffect(s, s.active, trig, { kind: 'player', player: opponentOf(s.active) });
  }
}
