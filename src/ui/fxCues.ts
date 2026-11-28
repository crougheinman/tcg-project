import { getDef } from '../cards/cards';
import { isCreature, isLand, power, toughness } from '../engine/rules';
import type { CardInstance, GameState, PlayerId } from '../engine/types';
import { findFirstStrikeClash } from './firstStrike';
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
  type CutInKind,
} from './fxTiming';
import { momentCues, type MomentCue } from './momentCues';
import { triggerCues } from './triggerCues';
import { zoneCues, type ZoneCue } from './zoneCues';

// The one place that reads two game states and says what the board should SHOW about the step between them.
//
// BoardFx used to do this inline: a 500-line effect that diffed the states, looked each thing up in the DOM, set timers and
// started animations all at once. `fxCues(before, after, ctx)` is now the diff, pure and unit-tested (against a copy of the old
// inline code, over every step of whole games): it returns an `FxPlan` of plain data, with every delay already worked out. BoardFx
// only turns the plan into pixels (finds the elements, starts the animations, owns the timers); it never looks at game rules.
// The older cue helpers (`momentCues`, `zoneCues`, `triggerCues`) stay as modules with their own tests; this is their one caller.
//
// Everything here is visual: it plays alongside the action and never delays it (online play is untouched).

export interface FxCtx {
  reducedMotion: boolean; // skips the first-strike cinematic, which would otherwise just black the screen out
}

/** A floating card with a cut-in or a label, for the store's spotlight queue. */
export interface SpotlightReq {
  card: CardInstance;
  ownerId: PlayerId;
  label: string;
  ms: number;
  cutIn?: CutInKind;
}

export type DeathStyle = 'fire' | 'debris' | 'wither';

export interface FxPlan {
  /** A different game replaced this one (Play Again): there is nothing to animate between two games; clear everything. */
  newGame: boolean;
  /** Spells (sorcery or instant) that entered a graveyard this step. */
  spells: { def: string; owner: PlayerId }[];
  /** A damage spell was cast: it defers its shake and explosion to the bolt's impact. */
  spellDamage: boolean;
  /** How long the first damage spell's projectile flies (a shuriken is quicker than a bolt). */
  boltMs: number;
  /** A creature spell-trigger (Pyre Adept) will charge and shoot: a non-damage spell's damage numbers wait for its fist. */
  triggerShot: boolean;
  /** Combat resolved this step (block step -> end), choreographed strike by strike. */
  combat: null | {
    attackers: string[];
    blocks: Record<string, string>; // blocker -> attacker
    blockerByAtk: Record<string, string>;
    fsShift: number; // the first-strike cinematic before the first strike, ms
    lungeAt: number[]; // when attacker i starts its move, ms from the step
    impactAt: number[]; // when attacker i's hit lands (its blocker's with it), ms
    faceDmgDelay: number; // when damage to a player lands (the first unblocked attacker's strike), 0 if none
    lifelinkAt: number; // when life gained in combat floats up
  };
  /** The first strike clash that gets its cinematic (null for reduced motion), with its spotlight length. */
  firstStrike: null | { card: CardInstance; owner: PlayerId; spotMs: number };
  lifeLost: { player: PlayerId; amount: number }[];
  lifeGained: { player: PlayerId; amount: number }[]; // combat only (spell heals have their own ritual)
  /** Creatures whose marked damage rose. */
  damaged: string[];
  /** Who or what the damage fx (a spell's bolt) should aim at, as the board finds it: a player, else the first damaged creature. */
  damageTarget: { kind: 'player'; player: PlayerId } | { kind: 'creature'; iid: string } | null;
  /** When damage bursts and numbers show: null = at once, else after this many ms (the hit that caused them). */
  damageFlushAt: number | null;
  /** Shake the damaged avatar now? Spell damage shakes on bolt impact and combat damage on strike impact, not here. */
  shakeAvatars: boolean;
  /** Floating labels over creatures: stat changes (green up / red down), then trigger labels (`lift` above the stat ones). */
  floats: { iid: string; text: string; up: boolean; lift: number }[];
  /** Spells that fly a projectile or flash (the smoke and heal spells play their own telegraph). */
  spellFx: { def: string; owner: PlayerId; damage: boolean; shuriken: boolean }[];
  /** Creature spell-triggers fired by a cast spell: each spotlights (at most two per spell) and, if it deals damage, charges and shoots a fist. */
  spellTriggers: { owner: PlayerId; creature: CardInstance; spotlight: SpotlightReq | null; shoots: boolean }[];
  moments: MomentCue[];
  zones: ZoneCue[];
  landsEntered: { iid: string; owner: PlayerId; art?: string }[];
  creaturesEntered: string[];
  /** Creatures that left the battlefield, each with when and how it should fall. */
  deaths: { card: CardInstance; owner: PlayerId; inCombat: boolean; delay: number; style: DeathStyle }[];
  /** Creatures with a dies trigger float up one last time as they fall (at most two at once). */
  lastBreaths: SpotlightReq[];
}

export function fxCues(before: GameState, after: GameState, ctx: FxCtx): FxPlan {
  const newGame = before.seed !== after.seed || after.turn < before.turn;
  const plan: FxPlan = {
    newGame,
    spells: [],
    spellDamage: false,
    boltMs: 0,
    triggerShot: false,
    combat: null,
    firstStrike: null,
    lifeLost: [],
    lifeGained: [],
    damaged: [],
    damageTarget: null,
    damageFlushAt: null,
    shakeAvatars: false,
    floats: [],
    spellFx: [],
    spellTriggers: [],
    moments: [],
    zones: [],
    landsEntered: [],
    creaturesEntered: [],
    deaths: [],
    lastBreaths: [],
  };
  if (newGame) return plan;
  const players = ['A', 'B'] as PlayerId[];

  // Spells that just entered a graveyard this action.
  const graveBefore = new Set([...before.players.A.graveyard, ...before.players.B.graveyard].map((c) => c.iid));
  for (const pid of players)
    for (const c of after.players[pid].graveyard)
      if (!graveBefore.has(c.iid)) {
        const t = getDef(c.def).type;
        if (t === 'sorcery' || t === 'instant') plan.spells.push({ def: c.def, owner: pid });
      }
  const dmgSpell = plan.spells.find((sp) => getDef(sp.def).effect?.type === 'damage');
  plan.spellDamage = !!dmgSpell;
  plan.boltMs = dmgSpell ? travelMsFor(dmgSpell.def) : 0;
  plan.triggerShot = plan.spells.some((sp) => {
    const spDef = getDef(sp.def);
    return after.players[sp.owner].battlefield.some((cr) => {
      const d = getDef(cr.def);
      return d.spellTrigger?.type === 'damage' && !(spDef.type === 'instant' && !d.spellTriggerInstant);
    });
  });

  // Resolved combat: strike i lands at strikeDelay(i), so damage numbers and bursts wait for the first hit.
  const resolved = after.lastCombat;
  const combatHit = before.phase === 'combat_block' && after.phase === 'end' && !!resolved;
  const blockerByAtk: Record<string, string> = {};
  if (resolved) for (const [blk, atk] of Object.entries(resolved.blocks)) blockerByAtk[atk] = blk;
  // A first striker clashing with a blocker / attacker gets a cinematic first; combat's strikes wait for it (fsShift).
  const fsClash = ctx.reducedMotion ? null : findFirstStrikeClash(before, after);
  const fsShift = fsClash ? fsIntroMs(fsClash.card.def) : 0;
  const strikeDelay = (i: number) => fsShift + i * STRIKE_STAGGER_MS + IMPACT_MS;
  const firstUnblocked = resolved ? resolved.attackers.findIndex((a) => !blockerByAtk[a]) : -1;
  const faceDmgDelay = combatHit && firstUnblocked >= 0 ? strikeDelay(firstUnblocked) : 0;
  if (fsClash) plan.firstStrike = { card: fsClash.card, owner: fsClash.owner, spotMs: fsSpotMs(fsClash.card.def) };
  if (combatHit && resolved) {
    plan.combat = {
      attackers: [...resolved.attackers],
      blocks: { ...resolved.blocks },
      blockerByAtk,
      fsShift,
      lungeAt: resolved.attackers.map((_, i) => fsShift + i * STRIKE_STAGGER_MS),
      impactAt: resolved.attackers.map((_, i) => strikeDelay(i)),
      faceDmgDelay,
      lifelinkAt: fsShift + IMPACT_MS + STRIKE_STAGGER_MS,
    };
  }

  // Damage: life lost at the avatars, damage marked on surviving creatures.
  for (const pid of players) {
    const d = before.players[pid].life - after.players[pid].life;
    if (d > 0) {
      plan.lifeLost.push({ player: pid, amount: d });
      plan.damageTarget = { kind: 'player', player: pid }; // the last one wins, as before
    }
  }
  plan.shakeAvatars = !plan.spellDamage && !combatHit;
  if (combatHit) {
    for (const pid of players) {
      const gain = after.players[pid].life - before.players[pid].life;
      if (gain > 0) plan.lifeGained.push({ player: pid, amount: gain });
    }
  }
  const beforeDmg = new Map<string, number>();
  for (const pid of players) for (const c of before.players[pid].battlefield) if (isCreature(c)) beforeDmg.set(c.iid, c.damage);
  for (const pid of players)
    for (const c of after.players[pid].battlefield)
      if (isCreature(c) && c.damage > (beforeDmg.get(c.iid) ?? 0)) {
        if (!plan.damageTarget) plan.damageTarget = { kind: 'creature', iid: c.iid };
        plan.damaged.push(c.iid);
      }
  // Flush damage feedback in sync with the hit that caused it: at the first strike's impact in combat, at the bolt's impact for a
  // damage spell (the charge already played before this action resolved), when the Adept's fist lands, else right away.
  if (combatHit && (faceDmgDelay || fsShift)) plan.damageFlushAt = faceDmgDelay || fsShift + IMPACT_MS;
  else if (plan.spellDamage) plan.damageFlushAt = plan.boltMs;
  else if (plan.triggerShot) plan.damageFlushAt = TRIGGER_CHARGE_MS + FIST_TRAVEL_MS;

  // Stat changes: buffs / debuffs and marked damage that persists. Combat damage on survivors clears in the same action, so it is not shown.
  const beforeStats = new Map<string, { p: number; t: number; d: number }>();
  for (const pid of players)
    for (const c of before.players[pid].battlefield) if (isCreature(c)) beforeStats.set(c.iid, { p: power(c), t: toughness(c), d: c.damage });
  for (const pid of players)
    for (const c of after.players[pid].battlefield) {
      if (!isCreature(c)) continue;
      const b = beforeStats.get(c.iid);
      if (!b) continue; // just entered: no delta to show
      const dP = power(c) - b.p;
      const dT = toughness(c) - b.t;
      const dDmg = c.damage - b.d;
      let text: string | null = null;
      let up = true;
      if (dP !== 0 || dT !== 0) {
        up = dP + dT > 0; // buffs are +/+, debuffs -/-
        text = `${dP >= 0 ? '+' : ''}${dP}/${dT >= 0 ? '+' : ''}${dT}`;
      } else if (dDmg > 0) {
        up = false; // took (persistent) damage: durability down
        text = `-${dDmg}`;
      }
      if (text) plan.floats.push({ iid: c.iid, text, up, lift: 6 });
    }
  // Landfall / attack trigger / Battle cry / Exalted / Morbid: a label over the creature that did it, well above the stat float
  for (const cue of triggerCues(before, after)) plan.floats.push({ iid: cue.iid, text: cue.label, up: true, lift: -34 });

  // Spells that fly a projectile or flash; Smoke (Grasp / Withering) and heal (Soothe / Soul Siphon) spells own their sequence via the telegraph.
  for (const sp of plan.spells) {
    if (SMOKE_SPELLS.has(sp.def) || HEAL_SPELLS.has(sp.def)) continue;
    plan.spellFx.push({ def: sp.def, owner: sp.owner, damage: getDef(sp.def).effect?.type === 'damage', shuriken: sp.def === 'shuriken_volley' });
  }

  // Creature spell-triggers (Pyre Adept & friends): when their controller casts a matching spell, EACH such creature fires.
  for (const sp of plan.spells) {
    const spDef = getDef(sp.def);
    let spotted = 0;
    for (const cr of after.players[sp.owner].battlefield) {
      const crDef = getDef(cr.def);
      if (!crDef.spellTrigger) continue;
      if (spDef.type === 'instant' && !crDef.spellTriggerInstant) continue;
      // the card floats up and glows while its skill fires (at most two, so a wide board of triggers cannot wall off the table)
      const spotlight: SpotlightReq | null =
        spotted++ < 2
          ? {
              card: cr,
              ownerId: sp.owner,
              label: `✦ ${crDef.name} triggers`,
              ...(TRIGGER_CUTINS[cr.def] ? { ms: TRIGGER_CUTIN_MS, cutIn: TRIGGER_CUTINS[cr.def] } : { ms: TRIGGER_SPOT_MS }),
            }
          : null;
      plan.spellTriggers.push({ owner: sp.owner, creature: cr, spotlight, shoots: crDef.spellTrigger.type === 'damage' });
    }
  }

  plan.moments = momentCues(before, after);
  plan.zones = zoneCues(before, after);

  // Things that entered: a land vaporizes into a mana orb; a creature slams down.
  const battleBefore = new Set([...before.players.A.battlefield, ...before.players.B.battlefield].map((c) => c.iid));
  for (const pid of players)
    for (const c of after.players[pid].battlefield) {
      if (battleBefore.has(c.iid)) continue;
      if (isLand(c)) plan.landsEntered.push({ iid: c.iid, owner: pid, art: getDef(c.def).art });
      else if (isCreature(c)) plan.creaturesEntered.push(c.iid);
    }

  // Deaths: the visual matches the cause (Grasp: stone debris, Withering: green wither, else fire), and the timing too: combat waits for the
  // killing strike, a fire-spell kill for the bolt, grasp / withering fire at once (their smoke telegraph already played).
  const graspKill = plan.spells.some((sp) => sp.def === 'grasp_from_grave');
  const witherKill = plan.spells.some((sp) => sp.def === 'withering_touch');
  const style: DeathStyle = graspKill ? 'debris' : witherKill ? 'wither' : 'fire';
  const deathDelay = (iid: string): number => {
    if (combatHit && resolved) {
      const ai = resolved.attackers.indexOf(iid); // an attacker that died in a clash
      if (ai >= 0) return strikeDelay(ai);
      const atk = resolved.blocks[iid]; // a blocker: killed on its attacker's strike
      const bi = atk ? resolved.attackers.indexOf(atk) : -1;
      return bi >= 0 ? strikeDelay(bi) : 0;
    }
    if (graspKill || witherKill) return 0;
    if (plan.spellDamage) return plan.boltMs; // explode when the bolt lands
    return 0;
  };
  const alive = new Set([...after.players.A.battlefield, ...after.players.B.battlefield].map((c) => c.iid));
  let breaths = 0;
  for (const pid of players)
    for (const c of before.players[pid].battlefield)
      if (isCreature(c) && !alive.has(c.iid) && getDef(c.def).onDeath && breaths++ < 2)
        plan.lastBreaths.push({ card: c, ownerId: pid, label: '✦ Last breath', ms: TRIGGER_SPOT_MS });
  for (const pid of players)
    for (const c of before.players[pid].battlefield)
      if (isCreature(c) && !alive.has(c.iid)) {
        const inCombat = combatHit && !!resolved && (resolved.attackers.includes(c.iid) || c.iid in resolved.blocks);
        plan.deaths.push({ card: c, owner: pid, inCombat, delay: deathDelay(c.iid), style });
      }

  return plan;
}
