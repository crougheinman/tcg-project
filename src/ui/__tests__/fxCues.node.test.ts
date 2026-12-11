import { describe, expect, it } from 'vitest';
import { CARDS, getDef } from '../../cards/cards';
import { isCreature, isLand, power, toughness } from '../../engine/rules';
import type { CardInstance, GameState, PlayerId } from '../../engine/types';
import { opponentOf } from '../../engine/types';
import { findFirstStrikeClash } from '../firstStrike';
import { fxCues } from '../fxCues';
import {
  FIST_TRAVEL_MS,
  HEAL_SPELLS,
  IMPACT_MS,
  SMOKE_SPELLS,
  STRIKE_STAGGER_MS,
  TRIGGER_CHARGE_MS,
  TRIGGER_CUTIN_MS,
  TRIGGER_CUTINS,
  TRIGGER_SPOT_MS,
  fsIntroMs,
  fsSpotMs,
  travelMsFor,
} from '../fxTiming';
import { momentCues } from '../momentCues';
import { triggerCues } from '../triggerCues';
import { zoneCues } from '../zoneCues';
import { transitions } from './helpers/gameStates';

// `fxCues` replaced a 500-line inline diff in BoardFx. `oldInline` below is that code, copied with the DOM, timers and animation
// calls taken out (what is left is only what it decided), and the plan must say the same thing over every step of whole games.

const PLAYERS = ['A', 'B'] as PlayerId[];

function oldInline(before: GameState, game: GameState, reduced: boolean) {
  const graveBefore = new Set([...before.players.A.graveyard, ...before.players.B.graveyard].map((c) => c.iid));
  const newSpells: { def: string; owner: PlayerId }[] = [];
  for (const pid of PLAYERS)
    for (const c of game.players[pid].graveyard)
      if (!graveBefore.has(c.iid)) {
        const t = getDef(c.def).type;
        if (t === 'sorcery' || t === 'instant') newSpells.push({ def: c.def, owner: pid });
      }
  const dmgSpell = newSpells.find((sp) => getDef(sp.def).effect?.type === 'damage');
  const spellDamage = !!dmgSpell;
  const boltMs = dmgSpell ? travelMsFor(dmgSpell.def) : 0;
  const triggerShot = newSpells.some((sp) => {
    const spDef = getDef(sp.def);
    return game.players[sp.owner].battlefield.some((cr) => {
      const d = getDef(cr.def);
      return d.spellTrigger?.type === 'damage' && !(spDef.type === 'instant' && !d.spellTriggerInstant);
    });
  });

  const resolved = game.lastCombat;
  const combatHit = before.phase === 'combat_block' && game.phase === 'end' && !!resolved;
  const blockerByAtk: Record<string, string> = {};
  if (resolved) for (const [blk, atk] of Object.entries(resolved.blocks)) blockerByAtk[atk] = blk;
  const fsClash = reduced ? null : findFirstStrikeClash(before, game);
  const fsShift = fsClash ? fsIntroMs(fsClash.card.def) : 0;
  const strikeDelay = (i: number) => fsShift + i * STRIKE_STAGGER_MS + IMPACT_MS;
  const firstUnblocked = resolved ? resolved.attackers.findIndex((a) => !blockerByAtk[a]) : -1;
  const faceDmgDelay = combatHit && firstUnblocked >= 0 ? strikeDelay(firstUnblocked) : 0;

  let dmgTargetSel: string | null = null;
  const lifeLost: { player: PlayerId; amount: number }[] = [];
  for (const pid of PLAYERS) {
    const d = before.players[pid].life - game.players[pid].life;
    if (d > 0) {
      dmgTargetSel = `[data-player="${pid}"]`;
      lifeLost.push({ player: pid, amount: d });
    }
  }
  const lifeGained: { player: PlayerId; amount: number }[] = [];
  if (combatHit)
    for (const pid of PLAYERS) {
      const gain = game.players[pid].life - before.players[pid].life;
      if (gain > 0) lifeGained.push({ player: pid, amount: gain });
    }
  const beforeDmg = new Map<string, number>();
  for (const pid of PLAYERS) for (const c of before.players[pid].battlefield) if (isCreature(c)) beforeDmg.set(c.iid, c.damage);
  const damaged: string[] = [];
  for (const pid of PLAYERS)
    for (const c of game.players[pid].battlefield)
      if (isCreature(c) && c.damage > (beforeDmg.get(c.iid) ?? 0)) {
        if (!dmgTargetSel) dmgTargetSel = `[data-iid="${c.iid}"]`;
        damaged.push(c.iid);
      }
  let flush: number | null = null;
  if (combatHit && (faceDmgDelay || fsShift)) flush = faceDmgDelay || fsShift + IMPACT_MS;
  else if (spellDamage) flush = boltMs;
  else if (triggerShot) flush = TRIGGER_CHARGE_MS + FIST_TRAVEL_MS;

  const beforeStats = new Map<string, { p: number; t: number; d: number }>();
  for (const pid of PLAYERS)
    for (const c of before.players[pid].battlefield) if (isCreature(c)) beforeStats.set(c.iid, { p: power(c), t: toughness(c), d: c.damage });
  const floats: { iid: string; text: string; up: boolean; lift: number }[] = [];
  for (const pid of PLAYERS)
    for (const c of game.players[pid].battlefield) {
      if (!isCreature(c)) continue;
      const b = beforeStats.get(c.iid);
      if (!b) continue;
      const dP = power(c) - b.p;
      const dT = toughness(c) - b.t;
      const dDmg = c.damage - b.d;
      let text: string | null = null;
      let up = true;
      if (dP !== 0 || dT !== 0) {
        up = dP + dT > 0;
        text = `${dP >= 0 ? '+' : ''}${dP}/${dT >= 0 ? '+' : ''}${dT}`;
      } else if (dDmg > 0) {
        up = false;
        text = `-${dDmg}`;
      }
      if (text) floats.push({ iid: c.iid, text, up, lift: 6 });
    }
  for (const cue of triggerCues(before, game)) floats.push({ iid: cue.iid, text: cue.label, up: true, lift: -34 });

  const spellFx: { def: string; owner: PlayerId; damage: boolean; shuriken: boolean }[] = [];
  for (const sp of newSpells) {
    if (SMOKE_SPELLS.has(sp.def) || HEAL_SPELLS.has(sp.def)) continue;
    spellFx.push({ def: sp.def, owner: sp.owner, damage: getDef(sp.def).effect?.type === 'damage', shuriken: sp.def === 'shuriken_volley' });
  }

  const spellTriggers: { owner: PlayerId; iid: string; spot: { label: string; ms: number; cutIn?: string } | null; shoots: boolean }[] = [];
  for (const sp of newSpells) {
    const spDef = getDef(sp.def);
    let spotted = 0;
    for (const cr of game.players[sp.owner].battlefield) {
      const crDef = getDef(cr.def);
      if (!crDef.spellTrigger) continue;
      if (spDef.type === 'instant' && !crDef.spellTriggerInstant) continue;
      let spot: { label: string; ms: number; cutIn?: string } | null = null;
      if (spotted++ < 2)
        spot = {
          label: `✦ ${crDef.name} triggers`,
          ...(TRIGGER_CUTINS[cr.def] ? { ms: TRIGGER_CUTIN_MS, cutIn: TRIGGER_CUTINS[cr.def] } : { ms: TRIGGER_SPOT_MS }),
        };
      spellTriggers.push({ owner: sp.owner, iid: cr.iid, spot, shoots: crDef.spellTrigger.type === 'damage' });
    }
  }

  const battleBefore = new Set([...before.players.A.battlefield, ...before.players.B.battlefield].map((c) => c.iid));
  const lands: { iid: string; owner: PlayerId; art?: string }[] = [];
  const creaturesEntered: string[] = [];
  for (const pid of PLAYERS)
    for (const c of game.players[pid].battlefield)
      if (!battleBefore.has(c.iid) && isLand(c)) lands.push({ iid: c.iid, owner: pid, art: getDef(c.def).art });
  for (const pid of PLAYERS)
    for (const c of game.players[pid].battlefield) if (!battleBefore.has(c.iid) && isCreature(c)) creaturesEntered.push(c.iid);

  const graspKill = newSpells.some((sp) => sp.def === 'grasp_from_grave');
  const witherKill = newSpells.some((sp) => sp.def === 'withering_touch');
  const style = graspKill ? 'debris' : witherKill ? 'wither' : 'fire';
  const deathDelay = (iid: string): number => {
    if (combatHit && resolved) {
      const ai = resolved.attackers.indexOf(iid);
      if (ai >= 0) return strikeDelay(ai);
      const atk = resolved.blocks[iid];
      const bi = atk ? resolved.attackers.indexOf(atk) : -1;
      return bi >= 0 ? strikeDelay(bi) : 0;
    }
    if (graspKill || witherKill) return 0;
    if (spellDamage) return boltMs;
    return 0;
  };
  const aliveNow = new Set([...game.players.A.battlefield, ...game.players.B.battlefield].map((c) => c.iid));
  const lastBreaths: string[] = [];
  let lb = 0;
  for (const pid of PLAYERS)
    for (const c of before.players[pid].battlefield)
      if (isCreature(c) && !aliveNow.has(c.iid) && getDef(c.def).onDeath && lb++ < 2) lastBreaths.push(c.iid);
  const deaths: { iid: string; owner: PlayerId; inCombat: boolean; delay: number; style: string }[] = [];
  for (const pid of PLAYERS)
    for (const c of before.players[pid].battlefield)
      if (isCreature(c) && !aliveNow.has(c.iid)) {
        const inCombat = combatHit && !!resolved && (resolved.attackers.includes(c.iid) || c.iid in resolved.blocks);
        deaths.push({ iid: c.iid, owner: pid, inCombat, delay: deathDelay(c.iid), style });
      }

  return {
    spells: newSpells,
    spellDamage,
    boltMs,
    triggerShot,
    lifeLost,
    lifeGained,
    damaged,
    damageTarget: dmgTargetSel,
    flush,
    shake: !spellDamage && !combatHit,
    floats,
    spellFx,
    spellTriggers,
    lands,
    creaturesEntered,
    deaths,
    lastBreaths,
    combat: combatHit && resolved ? { fsShift, strikes: resolved.attackers.map((_, i) => [fsShift + i * STRIKE_STAGGER_MS, strikeDelay(i)]), faceDmgDelay, lifelinkAt: fsShift + IMPACT_MS + STRIKE_STAGGER_MS } : null,
    firstStrike: fsClash ? { iid: fsClash.card.iid, owner: fsClash.owner, spotMs: fsSpotMs(fsClash.card.def) } : null,
    moments: momentCues(before, game),
    zones: zoneCues(before, game),
  };
}

// The same facts, read off an FxPlan.
function summarize(plan: ReturnType<typeof fxCues>) {
  const t = plan.damageTarget;
  return {
    spells: plan.spells,
    spellDamage: plan.spellDamage,
    boltMs: plan.boltMs,
    triggerShot: plan.triggerShot,
    lifeLost: plan.lifeLost,
    lifeGained: plan.lifeGained,
    damaged: plan.damaged,
    damageTarget: t ? (t.kind === 'player' ? `[data-player="${t.player}"]` : `[data-iid="${t.iid}"]`) : null,
    flush: plan.damageFlushAt,
    shake: plan.shakeAvatars,
    floats: plan.floats,
    spellFx: plan.spellFx,
    spellTriggers: plan.spellTriggers.map((s) => ({
      owner: s.owner,
      iid: s.creature.iid,
      spot: s.spotlight ? { label: s.spotlight.label, ms: s.spotlight.ms, ...(s.spotlight.cutIn ? { cutIn: s.spotlight.cutIn } : {}) } : null,
      shoots: s.shoots,
    })),
    lands: plan.landsEntered,
    creaturesEntered: plan.creaturesEntered,
    deaths: plan.deaths.map((d) => ({ iid: d.card.iid, owner: d.owner, inCombat: d.inCombat, delay: d.delay, style: d.style })),
    lastBreaths: plan.lastBreaths.map((l) => l.card.iid),
    combat: plan.combat ? { fsShift: plan.combat.fsShift, strikes: plan.combat.lungeAt.map((l, i) => [l, plan.combat!.impactAt[i]]), faceDmgDelay: plan.combat.faceDmgDelay, lifelinkAt: plan.combat.lifelinkAt } : null,
    firstStrike: plan.firstStrike ? { iid: plan.firstStrike.card.iid, owner: plan.firstStrike.owner, spotMs: plan.firstStrike.spotMs } : null,
    moments: plan.moments,
    zones: plan.zones,
  };
}

type Step = { before: GameState; after: GameState };

// One pass over every step of the games, shared by the tests below (it takes a few seconds). Examples of the rarer steps are kept
// (a handful each) for the scenario tests.
const seen = {
  steps: 0,
  mismatches: [] as string[],
  count: {} as Record<string, number>,
  first: null as Step | null,
  fsCombat: [] as Step[],
  multiCombat: [] as Step[],
  triggers: [] as Step[],
  violations: [] as string[],
};
const bump = (k: string, on: boolean) => {
  if (on) seen.count[k] = (seen.count[k] ?? 0) + 1;
};
const keep = (list: Step[], s: Step) => {
  if (list.length < 8) list.push(s);
};
let n = 0;
for (const step of transitions()) {
  const { before, after } = step;
  seen.steps++;
  seen.first ??= step;
  // reduced motion on every 7th step keeps the first-strike branch covered both ways
  const reduced = n++ % 7 === 0;
  const plan = fxCues(before, after, { reducedMotion: reduced });
  const want = oldInline(before, after, reduced);
  const got = summarize(plan);
  if (JSON.stringify(want) !== JSON.stringify(got) && seen.mismatches.length < 3) {
    const k = (Object.keys(want) as (keyof typeof want)[]).find((key) => JSON.stringify(want[key]) !== JSON.stringify(got[key]));
    seen.mismatches.push(`step ${seen.steps} field ${String(k)}: want ${JSON.stringify(want[k!])} got ${JSON.stringify(got[k!])}`);
  }
  bump('spells', plan.spells.length > 0);
  bump('spellDamage', plan.spellDamage);
  bump('triggerShot', plan.triggerShot);
  bump('spellTriggers', plan.spellTriggers.length > 0);
  bump('combat', !!plan.combat);
  bump('firstStrike', !!plan.firstStrike);
  bump('lifeLost', plan.lifeLost.length > 0);
  bump('lifeGained', plan.lifeGained.length > 0);
  bump('damaged', plan.damaged.length > 0);
  bump('floats', plan.floats.length > 0);
  bump('spellFx', plan.spellFx.length > 0);
  bump('lands', plan.landsEntered.length > 0);
  bump('creaturesEntered', plan.creaturesEntered.length > 0);
  bump('deaths', plan.deaths.length > 0);
  bump('deathsInCombat', plan.deaths.some((d) => d.inCombat));
  bump('deathsFire', plan.deaths.some((d) => d.style === 'fire'));
  bump('lastBreaths', plan.lastBreaths.length > 0);
  bump('moments', plan.moments.length > 0);
  bump('flushLater', plan.damageFlushAt !== null);
  bump('newGame', plan.newGame);
  // Examples kept for the scenario tests, and invariants that must hold at every step
  if (plan.firstStrike && plan.combat) keep(seen.fsCombat, step);
  if (plan.combat && plan.combat.attackers.length >= 2) keep(seen.multiCombat, step);
  if (plan.spellTriggers.length) keep(seen.triggers, step);
  if (plan.spellDamage && !plan.combat && (plan.damageFlushAt !== plan.boltMs || plan.shakeAvatars)) seen.violations.push(`spell flush at step ${seen.steps}`);
  if (plan.combat && (plan.shakeAvatars || (plan.combat.faceDmgDelay && plan.damageFlushAt !== plan.combat.faceDmgDelay))) seen.violations.push(`combat flush at step ${seen.steps}`);
  if (!plan.spellDamage && !plan.combat && !plan.triggerShot && plan.damageFlushAt !== null) seen.violations.push(`stray flush at step ${seen.steps}`);
}

describe('fxCues matches the code it replaced', () => {
  it('says the same thing as the old inline diff over every step of whole games', () => {
    expect(seen.steps, 'steps').toBeGreaterThan(5000);
    expect(seen.mismatches).toEqual([]);
  });

  it('the games actually exercise the cues (so the comparison above means something)', () => {
    const c = seen.count;
    for (const k of ['spells', 'spellDamage', 'combat', 'lifeLost', 'floats', 'spellFx', 'lands', 'creaturesEntered', 'deaths', 'deathsInCombat', 'deathsFire', 'flushLater'])
      expect(c[k] ?? 0, k).toBeGreaterThan(10);
    // a creature hurt by a spell is the thinnest of these (exactly 10 over the sample once the Pyromancer / Skyward lists changed): it only needs to turn up often
    expect(c.damaged ?? 0, 'damaged').toBeGreaterThan(5);
    // rarer ones: they only need to turn up
    for (const k of ['firstStrike', 'lifeGained', 'lastBreaths', 'moments', 'triggerShot', 'spellTriggers']) expect(c[k] ?? 0, k).toBeGreaterThan(0);
    expect(c.newGame ?? 0).toBe(0); // consecutive steps of one game are never a new game
  });
});

describe('fxCues scenarios', () => {
  const step = seen.first!;

  it('a different seed is a new game: the plan is empty', () => {
    const other = { ...step.after, seed: step.after.seed + 1 };
    const plan = fxCues(step.before, other, { reducedMotion: false });
    expect(plan.newGame).toBe(true);
    expect(plan.deaths).toEqual([]);
    expect(plan.landsEntered).toEqual([]);
    expect(plan.spells).toEqual([]);
  });

  it('the turn counter going back is a new game too (Play Again with the same seed)', () => {
    const before = { ...step.before, turn: 5 };
    const after = { ...step.after, turn: 1 };
    expect(fxCues(before, after, { reducedMotion: false }).newGame).toBe(true);
  });

  it('the same state twice shows nothing', () => {
    const plan = fxCues(step.before, step.before, { reducedMotion: false });
    expect(plan.newGame).toBe(false);
    expect(plan.deaths).toEqual([]);
    expect(plan.lifeLost).toEqual([]);
    expect(plan.damageFlushAt).toBeNull();
  });

  it('reduced motion never plays the first-strike cinematic and the strikes do not wait for it', () => {
    expect(seen.fsCombat.length).toBeGreaterThan(0);
    for (const { before, after } of seen.fsCombat) {
      const full = fxCues(before, after, { reducedMotion: false });
      const reduced = fxCues(before, after, { reducedMotion: true });
      expect(reduced.firstStrike).toBeNull();
      expect(reduced.combat!.fsShift).toBe(0);
      expect(full.combat!.fsShift).toBeGreaterThan(0);
      expect(full.combat!.lungeAt[0]).toBe(full.combat!.fsShift);
      expect(reduced.combat!.lungeAt[0]).toBe(0);
    }
  });

  it('combat strikes are staggered and every kill waits for its own strike', () => {
    expect(seen.multiCombat.length).toBeGreaterThan(0);
    for (const { before, after } of seen.multiCombat) {
      const plan = fxCues(before, after, { reducedMotion: true });
      const c = plan.combat!;
      for (let k = 1; k < c.attackers.length; k++) expect(c.lungeAt[k] - c.lungeAt[k - 1]).toBe(STRIKE_STAGGER_MS);
      for (let k = 0; k < c.attackers.length; k++) expect(c.impactAt[k] - c.lungeAt[k]).toBe(IMPACT_MS);
      for (const d of plan.deaths) {
        if (!d.inCombat) continue;
        const atk = c.attackers.includes(d.card.iid) ? d.card.iid : c.blocks[d.card.iid];
        expect(d.delay).toBe(c.impactAt[c.attackers.indexOf(atk)]);
      }
    }
  });

  it('damage feedback is held for the hit that caused it, and a plain step shows it at once (every step of the games)', () => {
    expect(seen.violations).toEqual([]);
    expect(seen.count.spellDamage).toBeGreaterThan(0);
  });

  it('a creature spell-trigger belongs to a creature that has one, and spotlights at most two per spell', () => {
    expect(seen.triggers.length).toBeGreaterThan(0);
    for (const { before, after } of seen.triggers) {
      const plan = fxCues(before, after, { reducedMotion: false });
      const spotted = plan.spellTriggers.filter((t) => t.spotlight).length;
      expect(spotted).toBeLessThanOrEqual(2 * plan.spells.length);
      for (const t of plan.spellTriggers) {
        expect(getDef(t.creature.def).spellTrigger).toBeDefined();
        expect(opponentOf(t.owner)).not.toBe(t.owner);
      }
    }
  });
});

// Rare steps the AI games do not produce, built by hand from a real state.
describe('fxCues on hand-built steps', () => {
  const base = seen.multiCombat[0].before; // a real mid-game state with creatures on both sides
  const mk = (def: string, owner: PlayerId, n: number): CardInstance => ({ iid: `t${def}${n}`, def, owner, tapped: false, summoningSick: false, damage: 0, buffP: 0, buffT: 0, blitz: false });
  const withBattlefield = (g: GameState, owner: PlayerId, cards: CardInstance[]): GameState => {
    const s = structuredClone(g);
    s.players[owner].battlefield = cards;
    return s;
  };

  it('life lost wins over damage on a creature as the damage target', () => {
    const owner = (['A', 'B'] as PlayerId[]).find((p) => base.players[p].battlefield.some(isCreature))!;
    const after = structuredClone(base);
    after.players[owner].life -= 2;
    const hurt = after.players[owner].battlefield.find(isCreature)!;
    hurt.damage += 1;
    const plan = fxCues(base, after, { reducedMotion: false });
    expect(plan.damageTarget).toEqual({ kind: 'player', player: owner });
    expect(plan.damaged).toEqual([hurt.iid]);
    // with no life lost the creature is the target
    const only = structuredClone(base);
    only.players[owner].battlefield.find(isCreature)!.damage += 1;
    expect(fxCues(base, only, { reducedMotion: false }).damageTarget).toEqual({ kind: 'creature', iid: hurt.iid });
  });

  it('only the first two creature spell-triggers spotlight, but all of them still fire', () => {
    const trig = Object.keys(CARDS).find((id) => getDef(id).type === 'creature' && getDef(id).spellTrigger && !getDef(id).spellTriggerInstant)!;
    const sorcery = Object.keys(CARDS).find((id) => getDef(id).type === 'sorcery')!;
    const before = withBattlefield(base, 'A', [mk(trig, 'A', 0), mk(trig, 'A', 1), mk(trig, 'A', 2)]);
    const after = structuredClone(before);
    after.players.A.graveyard.push(mk(sorcery, 'A', 9));
    const plan = fxCues(before, after, { reducedMotion: false });
    expect(plan.spellTriggers).toHaveLength(3);
    expect(plan.spellTriggers.map((t) => !!t.spotlight)).toEqual([true, true, false]);
  });

  it('only two creatures get a last breath when three with a dies trigger fall', () => {
    const dier = Object.keys(CARDS).find((id) => getDef(id).type === 'creature' && getDef(id).onDeath)!;
    const before = withBattlefield(base, 'A', [mk(dier, 'A', 0), mk(dier, 'A', 1), mk(dier, 'A', 2)]);
    const after = withBattlefield(before, 'A', []);
    const plan = fxCues(before, after, { reducedMotion: false });
    expect(plan.deaths).toHaveLength(3);
    expect(plan.lastBreaths).toHaveLength(2);
  });
});
