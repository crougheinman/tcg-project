import { describe, it, expect } from 'vitest';
import { createInitialState } from '../../engine/state';
import { applyAction } from '../../engine/reducer';
import { actorOf, validateAction, isCreature } from '../../engine/rules';
import type { Action, CardDef, CardInstance, CombatState, GameState, PendingTrigger, PlayerId } from '../../engine/types';
import { CARDS, getDef } from '../../cards/cards';
import { DECK_LIST } from '../../cards/decks';
import { pickAction } from '../../ai/ai';
import { playOptions } from '../playOptions';
import { IDLE, creatureTargetable, playerTargetable, step, type Ctx, type Effect, type Event, type Interaction } from '../interaction';
import { states, scramble, mulberry } from './helpers/gameStates';

// The interaction state machine (interaction.ts) on node: scenarios for each mode, then two property tests: whatever the
// player taps, the machine only ever sends the engine legal actions, and a whole game played through it (with the AI standing in
// for the buttons the machine does not own) ends cleanly.

const find = (pred: (d: CardDef) => boolean): string => Object.values(CARDS).find(pred)!.id;
const BODY = 'ashigaru';
const BOLT = 'cinderbolt'; // damage to any target
const TAKE = 'take_counter'; // destroys a TAPPED creature
const HEXPROOF = find((d) => d.type === 'creature' && !!d.keywords?.includes('hexproof'));
const WARDED = find((d) => d.type === 'creature' && !!d.ward);
const CYCLER = find((d) => d.type === 'creature' && d.cycling !== undefined);
const NINJA = find((d) => d.type === 'creature' && d.ninjutsu !== undefined);
const MANA_CREATURE = find((d) => d.type === 'creature' && !!d.activated);
const GEAR = find((d) => d.type === 'equipment' && !!d.equip);
const KICKER = find((d) => !!d.kicker);

const inst = (iid: string, def: string, owner: PlayerId, extra: Partial<CardInstance> = {}): CardInstance => ({ iid, def, owner, tapped: false, summoningSick: false, damage: 0, buffP: 0, buffT: 0, blitz: false, ...extra });

interface Zones { hand?: [string, string][]; bf?: ([string, string] | [string, string, Partial<CardInstance>])[]; gy?: [string, string][] }
/** A table in the main phase: A (me) has 5 untapped lands plus whatever is asked for, B the foe's cards. */
function table(o: { phase?: GameState['phase']; active?: PlayerId; A?: Zones; B?: Zones; pending?: Omit<PendingTrigger, 'controller'> & { controller?: PlayerId }; combat?: CombatState } = {}): GameState {
  let g = createInitialState(11, DECK_LIST[0].cards, DECK_LIST[1].cards);
  while (g.phase === 'mulligan') g = applyAction(g, { type: 'keepHand' });
  g = structuredClone(g);
  g.phase = o.phase ?? 'main1';
  g.active = o.active ?? 'A';
  g.combat = o.combat ?? null;
  g.pending = o.pending ? ({ controller: o.pending.controller ?? 'A', ...o.pending } as PendingTrigger) : null;
  for (const pid of ['A', 'B'] as PlayerId[]) {
    const z = (pid === 'A' ? o.A : o.B) ?? {};
    const p = g.players[pid];
    p.hand = (z.hand ?? []).map(([iid, def]) => inst(iid, def, pid));
    p.graveyard = (z.gy ?? []).map(([iid, def]) => inst(iid, def, pid));
    const lands = Array.from({ length: 5 }, (_, i) => inst(`${pid}land${i}`, 'aether_well', pid));
    p.battlefield = [...lands, ...(z.bf ?? []).map(([iid, def, extra]) => inst(iid, def, pid, extra as Partial<CardInstance>))];
    p.landPlayedThisTurn = false;
  }
  return g;
}

function ctxOf(game: GameState, localId: PlayerId = 'A', cardsLocked = false): Ctx {
  return { game, localId, myTurnToAct: !game.winner && actorOf(game) === localId, cardsLocked, opts: playOptions(game, localId) };
}

/** Feed events in order; returns the final state and every effect, checking each action against the engine on the way. */
function run(game: GameState, events: Event[], from: Interaction = IDLE, ctx: Ctx = ctxOf(game)) {
  let s = from;
  const effects: Effect[] = [];
  for (const ev of events) {
    const r = step(s, ev, ctx);
    s = r.state;
    effects.push(...r.effects);
  }
  return { s, effects, actions: effects.filter((e) => e.kind === 'dispatch' || e.kind === 'act').map((e) => (e as { action: Action }).action), notes: effects.filter((e) => e.kind === 'announce').map((e) => (e as { text: string }).text) };
}
const mode = (r: { s: Interaction }) => r.s.mode.kind;

describe('casting a spell', () => {
  it('a targeted spell waits for its target, then casts at it and the mode ends', () => {
    const g = table({ A: { hand: [['bolt', BOLT]] }, B: { bf: [['foe', BODY]] } });
    const wait = run(g, [{ type: 'handTap', iid: 'bolt' }]);
    expect(mode(wait)).toBe('castTarget');
    expect(wait.actions).toEqual([]);
    const done = run(g, [{ type: 'handTap', iid: 'bolt' }, { type: 'creatureTap', iid: 'foe', side: 'B' }]);
    expect(done.actions).toEqual([{ type: 'castSorcery', iid: 'bolt', target: { kind: 'creature', iid: 'foe' } }]);
    expect(mode(done)).toBe('idle');
  });

  it('can be aimed at a player (the avatar), and Cancel backs out', () => {
    const g = table({ A: { hand: [['bolt', BOLT]] }, B: { bf: [['foe', BODY]] } });
    const face = run(g, [{ type: 'handTap', iid: 'bolt' }, { type: 'faceTap', side: 'B' }]);
    expect(face.actions).toEqual([{ type: 'castSorcery', iid: 'bolt', target: { kind: 'player', player: 'B' } }]);
    const cancelled = run(g, [{ type: 'handTap', iid: 'bolt' }, { type: 'cancelMode' }]);
    expect(mode(cancelled)).toBe('idle');
    expect(cancelled.actions).toEqual([]);
  });

  it('the avatar takes only damage that may hit a player: a creature-only spell ignores it', () => {
    const g = table({ A: { hand: [['pump', find((d) => d.effect?.type === 'buff' && d.type === 'sorcery')], ['bolt', BOLT]], bf: [['mine', BODY]] } });
    const pump = run(g, [{ type: 'handTap', iid: 'pump' }]);
    expect(pump.s.mode.kind).toBe('castTarget');
    expect(playerTargetable(pump.s, ctxOf(g))).toBe(false);
    expect(run(g, [{ type: 'handTap', iid: 'pump' }, { type: 'faceTap', side: 'B' }]).actions).toEqual([]);
    expect(playerTargetable(run(g, [{ type: 'handTap', iid: 'bolt' }]).s, ctxOf(g))).toBe(true);
  });

  it('a face tap with no spell waiting does nothing', () => {
    const g = table({ B: { bf: [['foe', BODY]] } });
    const r = run(g, [{ type: 'faceTap', side: 'B' }]);
    expect(r.effects).toEqual([]);
  });

  it('a hexproof creature cannot be aimed at, but a creature of mine can', () => {
    const g = table({ A: { hand: [['bolt', BOLT]], bf: [['mine', BODY]] }, B: { bf: [['hex', HEXPROOF]] } });
    const bad = run(g, [{ type: 'handTap', iid: 'bolt' }, { type: 'creatureTap', iid: 'hex', side: 'B' }]);
    expect(bad.actions).toEqual([]);
    expect(mode(bad)).toBe('castTarget'); // still waiting for a legal target
    const ok = run(g, [{ type: 'handTap', iid: 'bolt' }, { type: 'creatureTap', iid: 'mine', side: 'A' }]);
    expect(ok.actions).toHaveLength(1);
  });

  it('a destroy spell takes only a tapped creature', () => {
    const g = table({ phase: 'combat_block', active: 'B', combat: { attackers: ['up', 'down'], blocks: {} }, A: { hand: [['tc', TAKE]] }, B: { bf: [['up', BODY], ['down', BODY, { tapped: true }]] } });
    const up = run(g, [{ type: 'handTap', iid: 'tc' }, { type: 'creatureTap', iid: 'up', side: 'B' }]);
    expect(up.actions).toEqual([]);
    const down = run(g, [{ type: 'handTap', iid: 'tc' }, { type: 'creatureTap', iid: 'down', side: 'B' }]);
    expect(down.actions).toEqual([{ type: 'castSorcery', iid: 'tc', target: { kind: 'creature', iid: 'down' } }]);
  });

  it('a ward the caster cannot pay for is said up front and the spell stays aimed', () => {
    // 1 land: the bolt (cost 1) is castable, but the warded target adds its ward
    const g = table({ A: { hand: [['bolt', BOLT]] }, B: { bf: [['w', WARDED]] } });
    g.players.A.battlefield = g.players.A.battlefield.slice(0, 1);
    const need = CARDS[BOLT].cost + (CARDS[WARDED].ward ?? 0);
    const r = run(g, [{ type: 'handTap', iid: 'bolt' }, { type: 'creatureTap', iid: 'w', side: 'B' }]);
    expect(r.actions).toEqual([]);
    expect(r.notes).toEqual([`⚠ Ward: that costs ${need} mana`]);
    expect(mode(r)).toBe('castTarget');
  });

  it('a modal / kicker / X spell opens its options first, then aims with them', () => {
    const g = table({ A: { hand: [['k', KICKER]] }, B: { bf: [['foe', BODY]] } });
    const open = run(g, [{ type: 'handTap', iid: 'k' }]);
    expect(mode(open)).toBe('castOptions');
    const after = run(g, [{ type: 'handTap', iid: 'k' }, { type: 'castChosen', opts: { kicked: true } }]);
    expect(after.s.mode).toMatchObject({ kind: 'castTarget', iid: 'k', opts: { kicked: true } });
    expect(run(g, [{ type: 'handTap', iid: 'k' }, { type: 'cancelMode' }]).s.mode.kind).toBe('idle');
  });

  it('lands, creatures and equipment play at once; unplayable cards and a locked board do nothing', () => {
    const g = table({ A: { hand: [['land', 'aether_well'], ['body', BODY], ['gear', GEAR]] } });
    expect(run(g, [{ type: 'handTap', iid: 'land' }]).actions).toEqual([{ type: 'playLand', iid: 'land' }]);
    expect(run(g, [{ type: 'handTap', iid: 'body' }]).actions).toEqual([{ type: 'castCreature', iid: 'body' }]);
    expect(run(g, [{ type: 'handTap', iid: 'gear' }]).actions).toEqual([{ type: 'castEquipment', iid: 'gear' }]);
    expect(run(g, [{ type: 'handTap', iid: 'body' }], IDLE, ctxOf(g, 'A', true)).actions).toEqual([]);
    const end = table({ phase: 'end', A: { hand: [['body', BODY]] } });
    expect(run(end, [{ type: 'handTap', iid: 'body' }]).actions).toEqual([]);
  });

  it('the situation changing drops a spell waiting for a target, but not a cycle pick', () => {
    const g = table({ A: { hand: [['bolt', BOLT], ['cy', CYCLER]] }, B: { bf: [['foe', BODY]] } });
    const aimed = run(g, [{ type: 'handTap', iid: 'bolt' }, { type: 'situation' }]);
    expect(mode(aimed)).toBe('idle');
    const cycling = run(g, [{ type: 'startCycle' }, { type: 'situation' }]);
    expect(mode(cycling)).toBe('cycle'); // `sync` ends it when it stops being possible, as before
  });
});

describe('cycle, ability and equip modes', () => {
  it('cycle: the next tap cycles a cycler, any other tap just ends the mode', () => {
    const g = table({ A: { hand: [['cy', CYCLER], ['body', BODY]] } });
    const yes = run(g, [{ type: 'startCycle' }, { type: 'handTap', iid: 'cy' }]);
    expect(yes.effects).toEqual([{ kind: 'act', action: { type: 'cycle', iid: 'cy' } }]);
    expect(mode(yes)).toBe('idle');
    const no = run(g, [{ type: 'startCycle' }, { type: 'handTap', iid: 'body' }]);
    expect(no.actions).toEqual([]);
    expect(mode(no)).toBe('idle');
  });

  it('sync ends cycle and ability when the phase moves on, something is pending, or it is not my move', () => {
    const g = table({ A: { hand: [['cy', CYCLER]] } });
    for (const start of ['startCycle', 'startAbility'] as const) {
      const live = run(g, [{ type: start }, { type: 'sync' }]);
      expect(mode(live)).toBe(start === 'startCycle' ? 'cycle' : 'ability');
      const moved = table({ phase: 'combat_attack', A: { hand: [['cy', CYCLER]] } });
      expect(run(moved, [{ type: start }, { type: 'sync' }]).s.mode.kind).toBe('idle');
      const pending = table({ pending: { kind: 'scry', source: '', def: '' } });
      expect(run(pending, [{ type: start }, { type: 'sync' }]).s.mode.kind).toBe('idle');
      const theirs = table({ active: 'B' });
      expect(run(theirs, [{ type: start }, { type: 'sync' }]).s.mode.kind).toBe('idle');
    }
  });

  it('ability: the next creature that can use its ability does; a creature that cannot just ends the mode', () => {
    const g = table({ A: { bf: [['mana', MANA_CREATURE], ['plain', BODY]] } });
    const yes = run(g, [{ type: 'startAbility' }, { type: 'creatureTap', iid: 'mana', side: 'A' }]);
    expect(yes.effects).toEqual([{ kind: 'act', action: { type: 'activate', iid: 'mana' } }]);
    expect(mode(yes)).toBe('idle');
    const no = run(g, [{ type: 'startAbility' }, { type: 'creatureTap', iid: 'plain', side: 'A' }]);
    expect(no.actions).toEqual([]);
    expect(mode(no)).toBe('idle');
  });

  it('equip: tap the gear, then a creature of mine; tapping the gear again cancels; foes are refused', () => {
    const g = table({ A: { bf: [['gear', GEAR], ['mine', BODY]] }, B: { bf: [['foe', BODY]] } });
    const picked = run(g, [{ type: 'equipTap', iid: 'gear' }]);
    expect(picked.s.mode).toEqual({ kind: 'equip', iid: 'gear' });
    expect(run(g, [{ type: 'equipTap', iid: 'gear' }, { type: 'equipTap', iid: 'gear' }]).s.mode.kind).toBe('idle');
    const done = run(g, [{ type: 'equipTap', iid: 'gear' }, { type: 'creatureTap', iid: 'mine', side: 'A' }]);
    expect(done.effects).toEqual([{ kind: 'act', action: { type: 'equip', equipment: 'gear', creature: 'mine' } }]);
    expect(mode(done)).toBe('idle');
    const foe = run(g, [{ type: 'equipTap', iid: 'gear' }, { type: 'creatureTap', iid: 'foe', side: 'B' }]);
    expect(foe.actions).toEqual([]);
    expect(mode(foe)).toBe('idle');
  });

  it('equip that cannot be afforded says why, and sync drops a pick that stopped being possible', () => {
    const g = table({ A: { bf: [['gear', GEAR], ['mine', BODY]] } });
    const broke = structuredClone(g);
    broke.players.A.battlefield.forEach((c) => { if (c.def === 'aether_well') c.tapped = true; });
    const r = run(broke, [{ type: 'equipTap', iid: 'gear' }]);
    expect(r.notes).toEqual(['⚠ Equip needs your main phase, the mana, and a creature to put it on']);
    expect(mode(r)).toBe('idle');
    const picked = run(g, [{ type: 'equipTap', iid: 'gear' }]).s;
    expect(step(picked, { type: 'sync' }, ctxOf(broke)).state.mode.kind).toBe('idle');
    expect(step(picked, { type: 'sync' }, ctxOf(g)).state).toBe(picked); // nothing changed: the same object
  });

  it('starting a second mode replaces the first (one mode at a time)', () => {
    const g = table({ A: { hand: [['bolt', BOLT]], bf: [['gear', GEAR], ['mine', BODY]] }, B: { bf: [['foe', BODY]] } });
    const r = run(g, [{ type: 'startCycle' }, { type: 'equipTap', iid: 'gear' }, { type: 'handTap', iid: 'bolt' }]);
    expect(r.s.mode).toMatchObject({ kind: 'castTarget', iid: 'bolt' });
  });
});

describe('pending choices', () => {
  it('sacrifice: only my own creature is taken', () => {
    const g = table({ pending: { kind: 'sacrifice', source: '', def: '' }, A: { bf: [['mine', BODY]] }, B: { bf: [['foe', BODY]] } });
    expect(run(g, [{ type: 'creatureTap', iid: 'mine', side: 'A' }]).effects).toEqual([{ kind: 'dispatch', action: { type: 'resolveTrigger', target: 'mine' } }]);
    expect(run(g, [{ type: 'creatureTap', iid: 'foe', side: 'B' }]).effects).toEqual([]);
  });

  it('an enter effect: any other creature may be hit, a hexproof one is refused with a notice, the source is ignored', () => {
    const g = table({ pending: { kind: 'enter', source: 'src', def: 'thornwood_brute' }, A: { bf: [['src', BODY]] }, B: { bf: [['foe', BODY], ['hex', HEXPROOF]] } });
    expect(run(g, [{ type: 'creatureTap', iid: 'foe', side: 'B' }]).actions).toEqual([{ type: 'resolveTrigger', target: 'foe' }]);
    expect(run(g, [{ type: 'creatureTap', iid: 'hex', side: 'B' }]).notes).toEqual(['⚠ That creature has hexproof']);
    expect(run(g, [{ type: 'creatureTap', iid: 'src', side: 'A' }]).effects).toEqual([]);
  });

  it('loot: any card in hand is discarded', () => {
    const g = table({ pending: { kind: 'discard', source: '', def: '' }, A: { hand: [['x', BODY]] } });
    expect(run(g, [{ type: 'handTap', iid: 'x' }]).actions).toEqual([{ type: 'resolveTrigger', target: 'x' }]);
    expect(run(g, [{ type: 'handTap', iid: 'x' }], IDLE, ctxOf(g, 'A', true)).actions).toEqual([]);
  });

  it('ninjutsu: pick a ninja, then an unblocked attacker; picking out of order says so; No ninjutsu clears the pick', () => {
    const g = table({
      pending: { kind: 'ninjutsu', source: '', def: '' },
      combat: { attackers: ['atk'], blocks: {} },
      A: { hand: [['ninja', NINJA], ['body', BODY]], bf: [['atk', BODY, { tapped: true }]] },
    });
    expect(run(g, [{ type: 'creatureTap', iid: 'atk', side: 'A' }]).notes).toEqual(['⚠ Pick a ninja in your hand first']);
    expect(run(g, [{ type: 'handTap', iid: 'body' }]).notes).toEqual(['⚠ Pick a ninja you can pay for']);
    const picked = run(g, [{ type: 'handTap', iid: 'ninja' }]);
    expect(picked.s.mode).toEqual({ kind: 'ninjutsu', ninja: 'ninja' });
    expect(run(g, [{ type: 'handTap', iid: 'ninja' }, { type: 'handTap', iid: 'ninja' }]).s.mode.kind).toBe('idle'); // tap again to put it back
    const swap = run(g, [{ type: 'handTap', iid: 'ninja' }, { type: 'creatureTap', iid: 'atk', side: 'A' }]);
    expect(swap.actions).toEqual([{ type: 'ninjutsu', ninja: 'ninja', attacker: 'atk' }]);
    expect(mode(swap)).toBe('idle');
    const skip = run(g, [{ type: 'handTap', iid: 'ninja' }, { type: 'skipNinjutsu' }]);
    expect(skip.actions).toEqual([{ type: 'skipNinjutsu' }]);
    expect(mode(skip)).toBe('idle');
    // the window closing takes the pick with it
    const over = table({ A: { hand: [['ninja', NINJA]] } });
    expect(step(picked.s, { type: 'sync' }, ctxOf(over)).state.mode.kind).toBe('idle');
  });
});

describe('attacking', () => {
  const setup = () => table({ phase: 'combat_attack', A: { bf: [['a1', BODY], ['a2', BODY], ['tired', BODY, { summoningSick: true }]] } });

  it('taps toggle attackers in order, and Attack sends exactly that list', () => {
    const g = setup();
    const r = run(g, [
      { type: 'creatureTap', iid: 'a1', side: 'A' },
      { type: 'creatureTap', iid: 'a2', side: 'A' },
      { type: 'creatureTap', iid: 'a1', side: 'A' }, // off again
      { type: 'creatureTap', iid: 'a1', side: 'A' }, // and on: now last
      { type: 'confirmAttack' },
    ]);
    expect(r.s.attackers).toEqual(['a2', 'a1']);
    expect(r.effects[r.effects.length - 1]).toEqual({ kind: 'act', action: { type: 'declareAttackers', attackers: ['a2', 'a1'] } });
  });

  it('a summoning-sick creature shakes its head instead of being picked', () => {
    const r = run(setup(), [{ type: 'creatureTap', iid: 'tired', side: 'A' }]);
    expect(r.effects).toEqual([{ kind: 'deny', iid: 'tired' }]);
    expect(r.s.attackers).toEqual([]);
  });

  it('an enemy creature cannot be picked as an attacker, and a locked board ignores taps', () => {
    const g = table({ phase: 'combat_attack', A: { bf: [['a1', BODY]] }, B: { bf: [['foe', BODY]] } });
    expect(run(g, [{ type: 'creatureTap', iid: 'foe', side: 'B' }]).s.attackers).toEqual([]);
    expect(run(g, [{ type: 'creatureTap', iid: 'a1', side: 'A' }], IDLE, ctxOf(g, 'A', true)).s.attackers).toEqual([]);
  });

  it('a creature dragged onto the enemy board arrives picked in the attack phase, and only a creature that can still attack', () => {
    const g = setup();
    const armed = step(IDLE, { type: 'armAttack', iid: 'a1' }, ctxOf(g)).state;
    const r = step(armed, { type: 'situation' }, ctxOf(g));
    expect(r.state.attackers).toEqual(['a1']);
    expect(r.state.autoAttack).toBeNull(); // used up
    const sick = step({ ...IDLE, autoAttack: 'tired' }, { type: 'situation' }, ctxOf(g)).state;
    expect(sick.attackers).toEqual([]);
    const main = table({ A: { bf: [['a1', BODY]] } });
    expect(step({ ...IDLE, autoAttack: 'a1' }, { type: 'situation' }, ctxOf(main)).state.attackers).toEqual([]); // not the attack phase yet
    expect(step(armed, { type: 'disarmAttack' }, ctxOf(g)).state.autoAttack).toBeNull();
  });

  it('a new situation wipes the picks', () => {
    const g = setup();
    const picked = run(g, [{ type: 'creatureTap', iid: 'a1', side: 'A' }]).s;
    expect(step(picked, { type: 'situation' }, ctxOf(g)).state.attackers).toEqual([]);
  });
});

describe('blocking', () => {
  // B attacks with two creatures; I (A) defend with two
  const setup = (extra: Partial<Zones> = {}) =>
    table({
      phase: 'combat_block',
      active: 'B',
      combat: { attackers: ['x1', 'x2'], blocks: {} },
      A: { bf: [['b1', BODY], ['b2', BODY]], ...extra },
      B: { bf: [['x1', BODY, { tapped: true }], ['x2', BODY, { tapped: true }]] },
    });

  it('blocker first, then its attacker; Confirm sends the plan', () => {
    const g = setup();
    const r = run(g, [{ type: 'creatureTap', iid: 'b1', side: 'A' }, { type: 'creatureTap', iid: 'x2', side: 'B' }]);
    expect(r.s.blocks).toEqual({ b1: 'x2' });
    expect(r.s.pending).toBeNull();
    const done = run(g, [{ type: 'creatureTap', iid: 'b1', side: 'A' }, { type: 'creatureTap', iid: 'x2', side: 'B' }, { type: 'confirmBlocks' }]);
    expect(done.effects[done.effects.length - 1]).toEqual({ kind: 'act', action: { type: 'declareBlockers', blocks: { b1: 'x2' } } });
  });

  it('Confirm with a blocker still waiting for its target nags instead of letting the attack through', () => {
    const g = setup();
    const r = run(g, [{ type: 'creatureTap', iid: 'b1', side: 'A' }, { type: 'confirmBlocks' }]);
    expect(r.s.pending).toBe('b1');
    expect(r.actions).toEqual([]);
    expect(r.notes).toEqual(['⚠ Tap an attacker for your selected blocker (or tap the blocker again to cancel)']);
  });

  it('tapping an assigned blocker takes the assignment back', () => {
    const g = setup();
    const r = run(g, [{ type: 'creatureTap', iid: 'b1', side: 'A' }, { type: 'creatureTap', iid: 'x1', side: 'B' }, { type: 'creatureTap', iid: 'b1', side: 'A' }]);
    expect(r.s.blocks).toEqual({});
  });

  it('a refused pairing explains why (one blocker per attacker)', () => {
    const g = setup();
    const r = run(g, [
      { type: 'creatureTap', iid: 'b1', side: 'A' }, { type: 'creatureTap', iid: 'x1', side: 'B' },
      { type: 'creatureTap', iid: 'b2', side: 'A' }, { type: 'creatureTap', iid: 'x1', side: 'B' },
    ]);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatch(/already blocked/);
  });

  it('sync drops a block whose attacker died, and says so; with nothing to drop it returns the same state', () => {
    const g = setup();
    const planned = run(g, [{ type: 'creatureTap', iid: 'b1', side: 'A' }, { type: 'creatureTap', iid: 'x1', side: 'B' }]).s;
    expect(step(planned, { type: 'sync' }, ctxOf(g)).state).toBe(planned);
    const killed = structuredClone(g);
    killed.combat = { attackers: ['x2'], blocks: {} };
    const r = step(planned, { type: 'sync' }, ctxOf(killed));
    expect(r.state.blocks).toEqual({});
    expect(r.effects).toEqual([{ kind: 'announce', text: '🛡 A planned block was removed — that creature is gone', ms: 2600 }]);
  });

  it('a planned block survives an instant being aimed (picks sit under the mode)', () => {
    const g = setup({ hand: [['soothe', 'soothe']] });
    const r = run(g, [{ type: 'creatureTap', iid: 'b1', side: 'A' }, { type: 'creatureTap', iid: 'x1', side: 'B' }, { type: 'handTap', iid: 'soothe' }]);
    expect(r.s.blocks).toEqual({ b1: 'x1' });
  });

  it('the hotseat defender is "me" (localId follows the actor)', () => {
    const g = setup();
    const r = run(g, [{ type: 'creatureTap', iid: 'b1', side: 'A' }, { type: 'creatureTap', iid: 'x1', side: 'B' }], IDLE, ctxOf(g, 'A'));
    expect(r.s.blocks).toEqual({ b1: 'x1' });
    // B is not the actor here, so nothing happens from B's side of the table
    const none = run(g, [{ type: 'creatureTap', iid: 'x1', side: 'A' }], IDLE, ctxOf(g, 'B'));
    expect(none.s.blocks).toEqual({});
  });
});

// ---- property tests ----

function seeds(g: GameState) {
  const out: Event[] = [];
  for (const pid of ['A', 'B'] as PlayerId[]) {
    for (const c of g.players[pid].hand) out.push({ type: 'handTap', iid: c.iid });
    for (const c of g.players[pid].battlefield) {
      out.push({ type: 'creatureTap', iid: c.iid, side: pid });
      out.push({ type: 'equipTap', iid: c.iid });
    }
  }
  return out;
}

/** Events the player can actually produce right now: the same gating the board's buttons have. */
function possible(game: GameState, ix: Interaction, c: Ctx, rnd: () => number): Event[] {
  const evs = seeds(game).filter((e) => e.type !== 'equipTap' || c.game.players[c.localId].battlefield.some((x) => x.iid === (e as { iid: string }).iid)); // equipTap is only wired to my own gear
  evs.push({ type: 'faceTap', side: 'A' }, { type: 'faceTap', side: 'B' }, { type: 'cancelMode' }, { type: 'situation' }, { type: 'sync' });
  if (c.myTurnToAct && game.phase === 'main1' && !game.pending) {
    if (c.opts.cyclable.size) evs.push({ type: 'startCycle' });
    if (c.opts.activatable.size) evs.push({ type: 'startAbility' });
  }
  // weight the taps that would complete the mode the player is in, so the walks finish what they start
  const me = game.players[c.localId];
  const heavy: Event[] = [];
  if (ix.mode.kind === 'ability') for (const iid of c.opts.activatable) heavy.push({ type: 'creatureTap', iid, side: c.localId });
  if (ix.mode.kind === 'cycle') for (const iid of c.opts.cyclable) heavy.push({ type: 'handTap', iid });
  if (ix.mode.kind === 'equip') for (const x of me.battlefield) heavy.push({ type: 'creatureTap', iid: x.iid, side: c.localId });
  if (ix.mode.kind === 'ninjutsu') for (const x of me.battlefield) heavy.push({ type: 'creatureTap', iid: x.iid, side: c.localId });
  if (ix.mode.kind === 'idle') {
    for (const iid of c.opts.playable) heavy.push({ type: 'handTap', iid });
    for (const iid of c.opts.equippable) heavy.push({ type: 'equipTap', iid });
  }
  for (let n = 0; n < 4; n++) evs.push(...heavy);
  if (c.myTurnToAct && game.phase === 'combat_attack') evs.push({ type: 'confirmAttack' });
  if (c.myTurnToAct && game.phase === 'combat_block' && !game.pending) evs.push({ type: 'confirmBlocks' });
  if (c.myTurnToAct && game.pending?.kind === 'ninjutsu') evs.push({ type: 'skipNinjutsu' });
  if (ix.mode.kind === 'castOptions') {
    // what the options modal offers for THIS card: an X, a kicker, a mode, never an option it does not have
    const spell = c.game.players[c.localId].hand.find((h) => h.iid === (ix.mode as { iid: string }).iid);
    const def = spell ? getDef(spell.def) : undefined;
    evs.push({ type: 'castChosen', opts: { ...(def?.x ? { x: 1 + Math.floor(rnd() * 2) } : {}), ...(def?.kicker ? { kicked: rnd() < 0.5 } : {}), ...(def?.modes ? { mode: Math.floor(rnd() * def.modes.length) } : {}) } });
  }
  return evs;
}

const legal = (g: GameState, a: Action): string | null => {
  try {
    validateAction(g, a);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
};

describe('the machine only ever sends the engine legal actions', () => {
  it('whatever is tapped, on real game states and scrambled ones', () => {
    const rnd = mulberry(99);
    const bad: string[] = [];
    const sent: Record<string, number> = {};
    const modes = new Set<string>();
    let walks = 0;
    let i = 0;
    for (const real of states()) {
      if (i++ % 4 !== 0) continue;
      for (const g of [real, scramble(real, rnd), scramble(real, rnd)]) {
        for (const pid of ['A', 'B'] as PlayerId[]) {
          walks++;
          const c = ctxOf(g, pid);
          let ix: Interaction = IDLE;
          for (let k = 0; k < 8; k++) {
            const evs = possible(g, ix, c, rnd);
            const ev = evs[Math.floor(rnd() * evs.length)];
            const r = step(ix, ev, c);
            ix = r.state;
            modes.add(ix.mode.kind);
            for (const e of r.effects) {
              if (e.kind !== 'dispatch' && e.kind !== 'act') continue;
              sent[e.action.type] = (sent[e.action.type] ?? 0) + 1;
              const why = legal(g, e.action);
              if (why) bad.push(`${ev.type} -> ${JSON.stringify(e.action)}: ${why} (${g.phase})`);
            }
          }
        }
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
    // the walk must have reached every mode and every kind of action the board sends, or passing proves little (the ninjutsu swap is rare in random walks; the scenarios above cover it)
    for (const m of ['castOptions', 'castTarget', 'cycle', 'ability', 'equip', 'ninjutsu']) expect(modes.has(m), m).toBe(true);
    for (const a of ['playLand', 'castCreature', 'castEquipment', 'castSorcery', 'cycle', 'activate', 'equip', 'declareAttackers', 'declareBlockers', 'resolveTrigger']) expect(sent[a] ?? 0, a).toBeGreaterThan(0);
    expect(walks).toBeGreaterThan(2000);
  });

  it('and a whole game steered through it, taps and all, plays to the end', () => {
    const rnd = mulberry(7);
    let sent = 0;
    for (const [a, b] of [[0, 1], [3, 5], [6, 2], [4, 7], [1, 0], [5, 3], [2, 6], [7, 4]]) {
      let g = createInitialState(1000 + a * 31 + b, DECK_LIST[a].cards, DECK_LIST[b].cards);
      let ix: Interaction = IDLE;
      let key = '';
      for (let n = 0; !g.winner && n < 3000; n++) {
        const pid = actorOf(g);
        const c = ctxOf(g, pid);
        const k = `${g.turn}:${g.active}:${g.phase}`;
        if (k !== key) {
          key = k;
          ix = step(ix, { type: 'situation' }, c).state;
        }
        ix = step(ix, { type: 'sync' }, c).state;
        const evs = possible(g, ix, c, rnd).filter((e) => e.type !== 'situation' && e.type !== 'sync');
        let next: Action | null = null;
        // a few random taps, then what a player does with the buttons the machine does not own (advance, keep, scry...), which the AI stands in for
        if (rnd() < 0.7 && !g.pending) {
          const ev = evs[Math.floor(rnd() * evs.length)];
          const r = step(ix, ev, c);
          ix = r.state;
          const e = r.effects.find((x) => x.kind === 'dispatch' || x.kind === 'act') as { action: Action } | undefined;
          if (e) {
            expect(legal(g, e.action), `${ev.type} -> ${JSON.stringify(e.action)} (${g.phase})`).toBeNull();
            next = e.action;
            sent++;
          }
        }
        g = applyAction(g, next ?? pickAction(g, pid));
      }
      expect(g.winner, `game ${a}v${b} did not finish`).toBeTruthy();
    }
    expect(sent).toBeGreaterThan(40);
  });
});

describe('derived views', () => {
  it('a spell waiting for a target lights exactly the creatures it may hit', () => {
    const g = table({ phase: 'combat_block', active: 'B', combat: { attackers: ['up', 'down', 'hex'], blocks: {} }, A: { hand: [['tc', TAKE]], bf: [['mine', BODY, { tapped: true }]] }, B: { bf: [['up', BODY], ['down', BODY, { tapped: true }], ['hex', HEXPROOF, { tapped: true }]] } });
    const aimed = run(g, [{ type: 'handTap', iid: 'tc' }]).s;
    const lit = [...g.players.A.battlefield, ...g.players.B.battlefield].filter((c) => isCreature(c)).filter((c) => creatureTargetable(aimed, ctxOf(g), c, g.players.A.battlefield.includes(c) ? 'A' : 'B')).map((c) => c.iid);
    expect(lit.sort()).toEqual(['down', 'mine']); // tapped, and not hexproof on the other side
  });
});
