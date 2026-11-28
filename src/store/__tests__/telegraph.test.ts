import { describe, expect, it } from 'vitest';
import { createInitialState } from '../../engine/state';
import type { Action, CardInstance, GameState, PlayerId } from '../../engine/types';
import { CARDS } from '../../cards/cards';
import { DECK_LIST } from '../../cards/decks';
import { CAST_MS, CHARGE_MS, CUTIN_MS, END_PAUSE_MS, HEAL_MS, HEAL_SPELLS, IAIJUTSU_MS, PHASE_PAUSE_MS, SMOKE_MS, SMOKE_SPELLS, skillMs, SKILL_CREATURES } from '../../ui/fxTiming';
import { phasePauseMs, spotlightFor, telegraphFor } from '../telegraph';

// What the store decides about the time around an action, as functions of the game state (no timers, no store).

const mk = (def: string, owner: PlayerId, n: number, o: Partial<CardInstance> = {}): CardInstance => ({ iid: `${def}${n}`, def, owner, tapped: false, summoningSick: false, damage: 0, buffP: 0, buffT: 0, blitz: false, ...o });

function table(hand: CardInstance[], battlefield: CardInstance[] = [], phase: GameState['phase'] = 'main1'): GameState {
  const g = createInitialState(7, DECK_LIST[0].cards, DECK_LIST[1].cards);
  g.phase = phase;
  g.active = 'A';
  g.mulligan = null;
  g.players.A.hand = hand;
  g.players.A.battlefield = [mk('aether_well', 'A', 1), mk('aether_well', 'A', 2), mk('aether_well', 'A', 3), mk('aether_well', 'A', 4), ...battlefield];
  g.players.B.battlefield = [];
  return g;
}
const sorcery = (c: CardInstance): Action => ({ type: 'castSorcery', iid: c.iid });

describe('telegraphFor', () => {
  it('only casts telegraph', () => {
    const g = table([]);
    expect(telegraphFor(g, { type: 'advance' })).toBeNull();
    expect(telegraphFor(g, { type: 'playLand', iid: 'x' })).toBeNull();
  });

  it('a card that is not in hand or graveyard does not telegraph', () => {
    expect(telegraphFor(table([]), { type: 'castSorcery', iid: 'ghost' })).toBeNull();
  });

  it('a burn spell charges at the caster', () => {
    const c = mk('cinderbolt', 'A', 5);
    expect(telegraphFor(table([c]), sorcery(c))).toMatchObject({ kind: 'charge', ms: CHARGE_MS, def: 'cinderbolt', casterId: 'A' });
  });

  it('a smoke spell keeps its target for the smoke', () => {
    const c = mk('grasp_from_grave', 'A', 5);
    const target = { kind: 'creature' as const, iid: 'victim' };
    expect(telegraphFor(table([c]), { type: 'castSorcery', iid: c.iid, target })).toEqual({ casterId: 'A', def: 'grasp_from_grave', kind: 'smoke', ms: SMOKE_MS, target });
  });

  it('a heal spell rituals for its own length', () => {
    const a = mk('soothe', 'A', 5);
    const b = mk('soul_siphon', 'A', 6);
    const g = table([a, b]);
    expect(telegraphFor(g, sorcery(a))).toMatchObject({ kind: 'heal', ms: HEAL_MS.soothe });
    expect(telegraphFor(g, sorcery(b))).toMatchObject({ kind: 'heal', ms: HEAL_MS.soul_siphon });
  });

  it('any other spell gets the plain spotlight window', () => {
    const c = mk('insight', 'A', 5);
    expect(telegraphFor(table([c]), sorcery(c))).toMatchObject({ kind: 'cast', ms: CAST_MS });
  });

  it('a creature with a skill cuts in; a vanilla creature does not telegraph', () => {
    const skilled = Object.keys(SKILL_CREATURES).find((id) => SKILL_CREATURES[id] !== 'Beast Blitz')!;
    const c = mk(skilled, 'A', 5);
    expect(telegraphFor(table([c]), { type: 'castCreature', iid: c.iid })).toMatchObject({ kind: 'cast', ms: skillMs(SKILL_CREATURES[skilled]) });
    const plain = mk('ashigaru', 'A', 6);
    expect(telegraphFor(table([plain]), { type: 'castCreature', iid: plain.iid })).toBeNull();
  });

  it('Kunoichi telegraphs only when a beast is on her side of the table (Beast Blitz)', () => {
    const k = mk('kunoichi', 'A', 5);
    expect(telegraphFor(table([k]), { type: 'castCreature', iid: k.iid })).toBeNull();
    const beast = mk('wolf_token', 'A', 6);
    expect(telegraphFor(table([k], [beast]), { type: 'castCreature', iid: k.iid })).toMatchObject({ kind: 'cast', ms: CUTIN_MS });
  });

  it('Iaijutsu Strike on Hana plays the film first', () => {
    const iai = mk('iaijutsu_strike', 'A', 5);
    const hana = mk('kensei_duelist', 'A', 6);
    const g = table([iai], [hana]);
    const action: Action = { type: 'castSorcery', iid: iai.iid, target: { kind: 'creature', iid: hana.iid } };
    expect(telegraphFor(g, action)).toMatchObject({ kind: 'cast', ms: IAIJUTSU_MS });
    expect(spotlightFor(g, action, IAIJUTSU_MS)).toMatchObject({ cinematic: 'iaijutsu', label: 'Iaijutsu' });
  });
});

describe('spotlightFor', () => {
  it('floats the card being cast, labelled by its type, and nothing for other actions', () => {
    const sp = mk('insight', 'A', 5);
    const g = table([sp]);
    expect(spotlightFor(g, sorcery(sp), 1300)).toMatchObject({ card: { iid: sp.iid }, ownerId: 'A', label: 'Casting', ms: 1300 });
    expect(spotlightFor(g, { type: 'advance' }, 1300)).toBeNull();
    expect(spotlightFor(g, { type: 'castSorcery', iid: 'ghost' }, 1300)).toBeNull();
  });

  it('an instant is labelled as one', () => {
    const id = Object.keys(CARDS).find((k) => CARDS[k].type === 'instant' && !SMOKE_SPELLS.has(k) && !HEAL_SPELLS.has(k))!;
    const inst = mk(id, 'A', 5);
    expect(spotlightFor(table([inst]), { type: 'castSorcery', iid: inst.iid }, 1300)?.label).toBe('Instant');
  });

  it('a skill creature gets its skill as the label and at least its own cut-in length', () => {
    const skilled = Object.keys(SKILL_CREATURES).find((id) => SKILL_CREATURES[id] !== 'Beast Blitz')!;
    const c = mk(skilled, 'A', 5);
    const sp = spotlightFor(table([c]), { type: 'castCreature', iid: c.iid }, 100)!;
    expect(sp.label).toBe(`✦ ${SKILL_CREATURES[skilled]}`);
    expect(sp.ms).toBe(Math.max(100, skillMs(SKILL_CREATURES[skilled])));
    // a longer window asked for by the caller is kept (the opponent's cast in PvP, the telegraph's own length vs AI)
    expect(spotlightFor(table([c]), { type: 'castCreature', iid: c.iid }, 99999)!.ms).toBe(99999);
  });

  it('Beast Blitz features Kunoichi with its cut-in', () => {
    const k = mk('kunoichi', 'A', 5);
    const beast = mk('wolf_token', 'A', 6);
    expect(spotlightFor(table([k], [beast]), { type: 'castCreature', iid: k.iid }, 100)).toMatchObject({ label: '✦ Beast Blitz', cutIn: 'blitz', ms: CUTIN_MS });
  });
});

describe('phasePauseMs', () => {
  const before = table([]);
  it('no pause when the phase and the active player are unchanged', () => {
    expect(phasePauseMs(before, { ...before })).toBe(0);
  });
  it('a banner pause after a phase change, a shorter one after the End phase begins', () => {
    expect(phasePauseMs(before, { ...before, phase: 'combat_attack' })).toBe(PHASE_PAUSE_MS);
    expect(phasePauseMs(before, { ...before, phase: 'end' })).toBe(END_PAUSE_MS);
    expect(phasePauseMs(before, { ...before, active: 'B' })).toBe(PHASE_PAUSE_MS);
  });
  it('none when the block step is empty (no banner is shown for it)', () => {
    const atk = mk('ashigaru', 'A', 9);
    const g = table([], [atk], 'combat_block');
    g.combat = { attackers: [atk.iid], blocks: {} };
    expect(phasePauseMs({ ...g, phase: 'combat_attack' }, g)).toBe(0);
  });
});
