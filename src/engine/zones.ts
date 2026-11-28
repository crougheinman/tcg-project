import { getDef } from '../cards/cards';
import type { CardInstance, GameState, PlayerId, PlayerState } from './types';
import { opponentOf } from './types';
import { availableMana, untappedLands } from './rules';

// Moving cards between zones and paying for them: the primitives every other part of the reducer builds on. They mutate the
// (already cloned) state they are given.

/** A creature is leaving play (or coming back as a new arrival): equipment attached to it is unattached, and it loses what the equipment granted. */
export function detachFrom(s: GameState, c: CardInstance): void {
  for (const pid of ['A', 'B'] as PlayerId[]) for (const e of s.players[pid].battlefield) if (e.attachedTo === c.iid) e.attachedTo = undefined;
  c.grantedKw = undefined;
}

export function name(iid: string, s: GameState): string {
  for (const pid of ['A', 'B'] as PlayerId[]) {
    const c = s.players[pid].battlefield
      .concat(s.players[pid].hand)
      .find((x) => x.iid === iid);
    if (c) return getDef(c.def).name;
  }
  return iid;
}

export function moveFromHand(p: PlayerState, iid: string, dest: PlayerState['battlefield']): void {
  const c = takeFromHand(p, iid);
  dest.push(c);
}

export function takeFromHand(p: PlayerState, iid: string) {
  const idx = p.hand.findIndex((c) => c.iid === iid);
  if (idx < 0) throw new Error('card not in hand');
  return p.hand.splice(idx, 1)[0];
}

export function takeFromGraveyard(p: PlayerState, iid: string) {
  const idx = p.graveyard.findIndex((c) => c.iid === iid);
  if (idx < 0) throw new Error('card not in graveyard');
  return p.graveyard.splice(idx, 1)[0];
}

export function payMana(p: PlayerState, cost: number): void {
  if (availableMana(p) < cost) throw new Error('not enough mana');
  const fromPool = Math.min(p.pool ?? 0, cost); // floating mana is spent first, so lands stay untapped
  if (fromPool) p.pool = (p.pool ?? 0) - fromPool;
  const lands = untappedLands(p);
  for (let i = 0; i < cost - fromPool; i++) lands[i].tapped = true;
}

export function drawCard(s: GameState, pid: PlayerId): void {
  const p = s.players[pid];
  if (p.library.length === 0) {
    s.winner = opponentOf(pid);
    s.log.push(`${pid} decks out and loses`);
    return;
  }
  p.hand.push(p.library.shift()!);
}

export function makeToken(s: GameState, defId: string, owner: PlayerId): CardInstance {
  return {
    iid: `c${s.nextIid++}`,
    def: defId,
    owner,
    tapped: false,
    summoningSick: true,
    damage: 0,
    buffP: 0,
    buffT: 0,
    auraP: 0,
    auraT: 0,
    blitz: false,
  };
}
