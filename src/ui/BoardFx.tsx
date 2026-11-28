import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { getDef } from '../cards/cards';
import { isCreature } from '../engine/rules';
import type { CardInstance, GameState, PlayerId } from '../engine/types';
import { fxCues, type FxPlan } from './fxCues';
import { opponentOf } from '../engine/types';
import { useGame } from '../store/gameStore';
import { DestroyFx } from './DestroyFx';
import {
  ChargeFx,
  DebrisFx,
  SlashFx,
  SmashDustFx,
  SmokeFx,
  SoulSiphonFx,
  SpellImpactFx,
  WitherFx,
  type SpellTheme,
} from './ImpactFx';
import { LandAbsorbFx, type LandAbsorb } from './LandAbsorbFx';
import { ProjectileFx, type Projectile } from './Projectile';
import {
  CHARGE_MS,
  ATTACK_MS,
  DEATH_CRACK_MS,
  DEATH_DUST_MS,
  FS_SLASH_MS,
  FS_CUTINS,
  IMPACT_MS,
  WINDUP_MS,
  PARKED_CUE_FAILSAFE_MS,
  PUNCH_MS,
  SLAM_DUST_MS,
  TRIGGER_CHARGE_MS,
  TRIGGER_CUTIN_MS,
  DISCARD_FX_MS,
  RAISE_FX_MS,
} from './fxTiming';
import { FirstStrikeFx } from './FirstStrikeFx';
import { CrackFx, DustFx } from './ShatterFx';
import { useTimers } from './useTimers';
import type { MomentCue } from './momentCues';
import { cutInRemainingMs } from './zoneCues';
import { ZoneFx } from './ZoneFx';
import type { Burst } from './Vfx';

// three.js is heavy — split it into its own chunk, loaded only in-game.
const VfxCanvas = lazy(() => import('./Vfx').then((m) => ({ default: m.VfxCanvas })));

const TRIGGER_THEME: SpellTheme = { core: '#fff2cf', glow: '#ff8a33', ring: '#ff5a2a' };

/**
 * The board's visual-effects engine. Diffs each new GameState against the
 * previous one and spawns the matching flourishes (particle bursts, damage
 * floaters, combat lunges/slashes, spell bursts, destruction sequences).
 * Self-contained: reads `game`, owns all fx state, queries the DOM by the
 * data-attributes Board renders. Pure flourish — never dispatches.
 */
export function BoardFx({ game, locked = false }: { game: GameState; locked?: boolean }) {
  // The Charge waits here for the block-step phase banner to leave (see the moment cues below).
  const parkedCues = useRef<MomentCue[]>([]);
  const [bursts, setBursts] = useState<Burst[]>([]);
  const [faceFlash, setFaceFlash] = useState(0);
  const [fsFx, setFsFx] = useState<{ id: number; side: 'me' | 'foe' } | null>(null);
  const [dmgNums, setDmgNums] = useState<{ id: number; x: number; y: number; amt: number }[]>([]);
  const [statFloats, setStatFloats] = useState<
    { id: number; x: number; y: number; text: string; up: boolean }[]
  >([]);
  const [slashes, setSlashes] = useState<{ id: number; x: number; y: number }[]>([]);
  const [dusts, setDusts] = useState<{ id: number; x: number; y: number }[]>([]);
  const [blockFx, setBlockFx] = useState<{ id: number; x: number; y: number }[]>([]);
  const [landAbsorbs, setLandAbsorbs] = useState<LandAbsorb[]>([]);
  const [projectiles, setProjectiles] = useState<Projectile[]>([]);
  const [destroys, setDestroys] = useState<
    { id: number; x: number; y: number; style: 'fire' | 'debris' | 'wither' }[]
  >([]);
  // A creature killed in combat: cracks ride inside its card (portalled into `el`), then the card
  // bursts into pieces (`crumbles`) fixed over where it stood. See ShatterFx.
  const [cracks, setCracks] = useState<{ id: number; el: Element }[]>([]);
  const [crumbles, setCrumbles] = useState<
    { id: number; x: number; y: number; w: number; h: number; art?: string; rot: number }[]
  >([]);
  const [smokes, setSmokes] = useState<
    { id: number; x: number; y: number; color: string; ms: number }[]
  >([]);
  const [siphons, setSiphons] = useState<{ id: number; x: number; y: number; ms: number }[]>([]);
  // A card discarded by Rot / raised by Grave Call, shown mid-table (ZoneFx).
  const [zoneFx, setZoneFx] = useState<
    { id: number; kind: 'discard' | 'raise'; card: CardInstance; side: 'me' | 'foe'; ms: number }[]
  >([]);
  const [spellFx, setSpellFx] = useState<
    { id: number; theme: SpellTheme; x: number; y: number; big?: boolean } | null
  >(null);
  const [charges, setCharges] = useState<
    { id: number; x: number; y: number; theme: SpellTheme; ms: number }[]
  >([]);

  // Every delayed step below goes through `later`, so leaving the board or
  // starting a new game cannot leave a strike or an explosion armed.
  const { later, clearAll } = useTimers();
  const prevGame = useRef<GameState>(game);
  const burstId = useRef(0);
  const dmgId = useRef(0);
  const creatureRects = useRef<Record<string, { x: number; y: number }>>({});

  // A spell is telegraphing (store-driven, before it resolves): 'charge' plays a
  // burn orb + screen shake at the caster; 'smoke' plays colored smoke at the
  // target card. Clears when the store applies the spell.
  const charging = useGame((s) => s.charging);
  useEffect(() => {
    if (!charging) return;
    if (charging.kind === 'cast') return; // spotlight only — CastSpotlight draws it
    if (charging.kind === 'smoke') {
      // smoke rises from the TARGET card (violet = Grasp, green = Withering)
      const t = charging.target;
      const sel =
        t?.kind === 'creature'
          ? `[data-iid="${t.iid}"]`
          : t?.kind === 'player'
            ? `[data-player="${t.player}"]`
            : null;
      const el = sel ? document.querySelector(sel) : null;
      const r = el?.getBoundingClientRect();
      if (!r) return;
      const color = SMOKE_COLOR[charging.def] ?? SMOKE_COLOR.default;
      const id = dmgId.current++;
      setSmokes((s) => [
        ...s,
        { id, x: r.left + r.width / 2, y: r.top + r.height / 2, color, ms: charging.ms },
      ]);
      return () => setSmokes((s) => s.filter((x) => x.id !== id));
    }
    if (charging.kind === 'heal') {
      // Self-heal ritual at the caster's own avatar: green smoke + green glow, and
      // (Soul Siphon) green souls streaming into it, for the whole window.
      const av = document.querySelector(`[data-player="${charging.casterId}"]`) as HTMLElement | null;
      const r = av?.getBoundingClientRect();
      if (!r) return;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const id = dmgId.current++;
      setSmokes((s) => [...s, { id, x, y, color: '#6ad46a', ms: charging.ms }]);
      if (charging.def === 'soul_siphon') {
        setSiphons((sf) => [...sf, { id, x, y, ms: charging.ms }]);
      }
      av?.animate(
        [
          { filter: 'drop-shadow(0 0 0 rgba(110,224,106,0)) brightness(1)' },
          { filter: 'drop-shadow(0 0 18px rgba(110,224,106,0.95)) brightness(1.2)' },
          { filter: 'drop-shadow(0 0 18px rgba(110,224,106,0.95)) brightness(1.2)' },
          { filter: 'drop-shadow(0 0 0 rgba(110,224,106,0)) brightness(1)' },
        ],
        { duration: charging.ms, easing: 'ease-in-out', fill: 'both' },
      );
      return () => {
        setSmokes((s) => s.filter((x) => x.id !== id));
        setSiphons((sf) => sf.filter((x) => x.id !== id));
      };
    }
    // 'charge': burn orb + intensifying shake at the caster
    const av = document.querySelector(`[data-player="${charging.casterId}"]`);
    const ar = av?.getBoundingClientRect();
    const theme = SPELL_FX[charging.def] ?? SPELL_FX.default;
    const id = dmgId.current++;
    if (ar) {
      setCharges((c) => [
        ...c,
        { id, x: ar.left + ar.width / 2, y: ar.top + ar.height / 2, theme, ms: CHARGE_MS },
      ]);
    }
    chargeShake(document.querySelector('.board'), CHARGE_MS);
    return () => setCharges((c) => c.filter((x) => x.id !== id));
  }, [charging]);

  // Both read only the store and a ref, so they are stable: the effects below can list them without re-running.
  const showCue = useCallback(
    (cue: MomentCue) =>
      useGame.getState().pushSpotlight({
        card: cue.card,
        ownerId: cue.ownerId,
        label: cue.label,
        ms: TRIGGER_CUTIN_MS,
        cutIn: cue.kind,
      }),
    [],
  );
  const flushCues = useCallback(() => {
    for (const cue of parkedCues.current.splice(0)) showCue(cue);
  }, [showCue]);
  const wasLocked = useRef(false);
  useEffect(() => {
    if (wasLocked.current && !locked) flushCues();
    wasLocked.current = locked;
  }, [locked, flushCues]);

  // Each new game state: `fxCues` (fxCues.ts, pure and tested) works out what the step looked like and when each part lands; this
  // turns that plan into pixels: finds the elements, starts the animations, owns the timers. No game rules are read here.
  useEffect(() => {
    const before = prevGame.current;
    prevGame.current = game;
    if (!before || before === game) return;
    const plan = fxCues(before, game, { reducedMotion: !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    // A different game replaced this one (Play Again). Diffing the old table against a fresh one reads every creature as
    // "destroyed" and used to set them all on fire; there is nothing to animate between two games.
    if (plan.newGame) {
      clearAll();
      parkedCues.current = [];
      creatureRects.current = {};
      setDestroys([]);
      setProjectiles([]);
      setCharges([]);
      setSlashes([]);
      setDusts([]);
      return;
    }
    const players = ['A', 'B'] as PlayerId[];
    const add: Burst[] = [];
    const spawnAt = (sel: string, color: string, n: number) => {
      const el = document.querySelector(sel);
      if (!el) return;
      const r = el.getBoundingClientRect();
      add.push({ id: burstId.current++, x: r.left + r.width / 2, y: r.top + r.height / 2, color, n });
    };
    const resolved = plan.combat;
    const selOf = (t: NonNullable<FxPlan['damageTarget']>) => (t.kind === 'player' ? `[data-player="${t.player}"]` : `[data-iid="${t.iid}"]`);

    // Damage: a burst and a number at each avatar that lost life, a burst on each surviving creature that took damage.
    const newDmgNums: { id: number; x: number; y: number; amt: number }[] = [];
    for (const l of plan.lifeLost) {
      spawnAt(`[data-player="${l.player}"]`, '#ff7a33', Math.min(48, 14 + l.amount * 3));
      const el = document.querySelector(`[data-player="${l.player}"]`);
      if (el) {
        const r = el.getBoundingClientRect();
        newDmgNums.push({ id: dmgId.current++, x: r.left + r.width / 2, y: r.top, amt: l.amount });
        // spell damage shakes on bolt impact; combat damage shakes on strike impact
        if (plan.shakeAvatars) shakeEl(el as HTMLElement);
      }
    }
    // Lifelink: life gained in combat floats up in green at the avatar (spell heals have their own ritual).
    for (const g of plan.lifeGained) {
      const el = document.querySelector(`[data-player="${g.player}"]`);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const f = { id: dmgId.current++, x: r.left + r.width / 2, y: r.top, text: `+${g.amount}`, up: true };
      later(() => setStatFloats((sf) => [...sf, f]), resolved?.lifelinkAt ?? 0);
    }
    for (const iid of plan.damaged) spawnAt(`[data-iid="${iid}"]`, '#ff5a4a', 18);
    const flushDamage = () => {
      if (add.length) setBursts((b) => [...b, ...add]);
      if (newDmgNums.length) setDmgNums((n) => [...n, ...newDmgNums]);
    };
    if (plan.damageFlushAt !== null) later(flushDamage, plan.damageFlushAt);
    else flushDamage();

    // Floating numbers and labels at the creatures: stat changes (green up / red down) and trigger labels,
    // same drift-down-and-fade as the "Mana +1" float.
    const newStatFloats: { id: number; x: number; y: number; text: string; up: boolean }[] = [];
    for (const f of plan.floats) {
      const el = document.querySelector(`[data-iid="${f.iid}"]`);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      newStatFloats.push({ id: dmgId.current++, x: r.left + r.width / 2, y: r.top + f.lift, text: f.text, up: f.up });
    }
    if (newStatFloats.length) setStatFloats((s) => [...s, ...newStatFloats]);

    // Spell impact: a damage spell fires a bolt from the caster's avatar to its target; burst + shake + creature-destroy all land
    // on impact. Any charge-up already played (store-driven) before this action resolved, so here we just fire the bolt. If the
    // target creature just DIED, aim at its last known spot (its DOM node is gone) so the bolt still lands where it stood.
    let spellToX = 0;
    let spellToY = 0;
    let spellHasTarget = false;
    const dmgTargetSel = plan.damageTarget ? selOf(plan.damageTarget) : null;
    let spellTargetSel: string | null = dmgTargetSel;
    if (dmgTargetSel) {
      const r = document.querySelector(dmgTargetSel)?.getBoundingClientRect();
      if (r) {
        spellToX = r.left + r.width / 2;
        spellToY = r.top + r.height / 2;
        spellHasTarget = true;
      }
    }
    if (!spellHasTarget) {
      const gone = plan.deaths.find((d) => creatureRects.current[d.card.iid]);
      if (gone) {
        const r = creatureRects.current[gone.card.iid];
        spellToX = r.x;
        spellToY = r.y;
        spellHasTarget = true;
        spellTargetSel = null; // creature is gone: nothing to shake on impact
      }
    }
    for (const sp of plan.spellFx) {
      const theme = SPELL_FX[sp.def] ?? SPELL_FX.default;
      if (sp.damage && spellHasTarget) {
        const av = document.querySelector(`[data-player="${sp.owner}"]`);
        const ar = av?.getBoundingClientRect();
        setProjectiles((p) => [
          ...p,
          {
            id: dmgId.current++,
            fromX: ar ? ar.left + ar.width / 2 : spellToX,
            fromY: ar ? ar.top + ar.height / 2 : spellToY,
            toX: spellToX,
            toY: spellToY,
            targetSel: spellTargetSel,
            theme,
            kind: sp.shuriken ? 'shuriken' : 'bolt',
          },
        ]);
      } else {
        // non-damage spell (draw / etc.) -> flash at the target or screen centre
        const el = dmgTargetSel ? document.querySelector(dmgTargetSel) : null;
        const r = el?.getBoundingClientRect();
        setSpellFx({
          id: dmgId.current++,
          theme,
          x: r ? r.left + r.width / 2 : window.innerWidth / 2,
          y: r ? r.top + r.height / 2 : window.innerHeight / 2,
        });
      }
    }

    // Creature spell-triggers (Pyre Adept & friends): each charges a bolt at its own card, then shoots it at the opponent.
    // The charge appears exactly where the creature stands.
    for (const t of plan.spellTriggers) {
      if (t.spotlight) useGame.getState().pushSpotlight(t.spotlight);
      if (!t.shoots) continue;
      const cr = t.creature;
      const oppId = opponentOf(t.owner);
      const oppAv = document.querySelector(`[data-player="${oppId}"]`);
      const or = oppAv?.getBoundingClientRect();
      const el = document.querySelector(`[data-iid="${cr.iid}"]`);
      if (!el) continue;
      const cardR = el.getBoundingClientRect();
      const fromX = cardR.left + cardR.width / 2;
      const fromY = cardR.top + cardR.height / 2;
      const toX = or ? or.left + or.width / 2 : fromX;
      const toY = or ? or.top + or.height / 2 : fromY;
      const chId = dmgId.current++;
      setCharges((c) => [...c, { id: chId, x: fromX, y: fromY, theme: TRIGGER_THEME, ms: TRIGGER_CHARGE_MS }]);
      later(() => {
        setCharges((c) => c.filter((x) => x.id !== chId));
        // The Adept jabs toward the target as the flaming fist leaves its card.
        punchTo(stackEl(cr.iid), oppAv);
        setProjectiles((p) => [
          ...p,
          {
            id: dmgId.current++,
            fromX,
            fromY,
            toX,
            toY,
            targetSel: `[data-player="${oppId}"]`,
            theme: TRIGGER_THEME,
            kind: 'fist',
          },
        ]);
      }, TRIGGER_CHARGE_MS);
    }

    // Signature moments (The Charge, Thunder, Last breath): the creature's card floats up under its cut-in.
    // Declaring attackers also raises the block-step phase banner, so The Charge is parked until the banner
    // has left (`locked` falls), with a failsafe in case no banner ever comes.
    for (const cue of plan.moments) {
      if (cue.on === 'attack') {
        parkedCues.current.push(cue);
        later(flushCues, PARKED_CUE_FAILSAFE_MS);
      } else showCue(cue);
    }

    // A card changed zone because of a skill: Rot discards one, Grave Call returns one. It is shown after the
    // cast's cut-in has finished (online the cut-in plays alongside the action, so wait out what is left of it).
    for (const cue of plan.zones) {
      const st = useGame.getState();
      const mineId = st.mode === 'hotseat' ? before.active : st.myId;
      const wait = cutInRemainingMs(st.spotlights, cue.kind === 'discard' ? ['rot'] : ['grave'], Date.now());
      const ms = cue.kind === 'discard' ? DISCARD_FX_MS : RAISE_FX_MS;
      const fx = { id: dmgId.current++, kind: cue.kind, card: cue.card, side: cue.ownerId === mineId ? ('me' as const) : ('foe' as const), ms };
      later(() => setZoneFx((z) => [...z, fx]), wait);
      later(() => setZoneFx((z) => z.filter((x) => x.id !== fx.id)), wait + ms);
    }

    // A land just entered -> it vaporizes into a blue mana orb that flies to its
    // controller's avatar (the land card itself is hidden; the mana readout is it now).
    const newLands: LandAbsorb[] = [];
    for (const land of plan.landsEntered) {
      const avatar = document.querySelector(`[data-player="${land.owner}"]`);
      const bf = avatar?.closest('.player-zone')?.querySelector('.battlefield') ?? null;
      const fr = bf?.getBoundingClientRect();
      const ar = avatar?.getBoundingClientRect();
      if (!ar) continue;
      const toX = ar.left + ar.width / 2;
      const toY = ar.top + ar.height / 2;
      newLands.push({
        id: dmgId.current++,
        fromX: fr ? fr.left + fr.width / 2 : toX,
        fromY: fr ? fr.top + fr.height / 2 : toY - 80,
        toX,
        toY,
        art: land.art,
        pid: land.owner,
      });
    }
    if (newLands.length) setLandAbsorbs((la) => [...la, ...newLands]);

    // A creature just entered -> table-smash dust when its slam lands (~140ms in).
    for (const iid of plan.creaturesEntered) {
      const el = document.querySelector(`[data-iid="${iid}"]`);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const d = { id: dmgId.current++, x: r.left + r.width / 2, y: r.top + r.height * 0.78 };
      later(() => setDusts((s) => [...s, d]), SLAM_DUST_MS);
      later(() => setDusts((s) => s.filter((x) => x.id !== d.id)), SLAM_DUST_MS + 800);
    }

    // A first striker clashing with a blocker/attacker gets a cinematic first: its card floats under "First Strike!", then a
    // blackout and three slashes. Combat's strikes wait for it (fsShift).
    if (plan.firstStrike) {
      const fs = plan.firstStrike;
      const st = useGame.getState();
      const mineId = st.mode === 'hotseat' ? before.active : st.myId;
      st.pushSpotlight({ card: fs.card, ownerId: fs.owner, label: 'First Strike!', ms: fs.spotMs, cutIn: FS_CUTINS[fs.card.def] });
      const fx = { id: dmgId.current++, side: fs.owner === mineId ? ('me' as const) : ('foe' as const) };
      later(() => setFsFx(fx), fs.spotMs);
      later(() => setFsFx((cur) => (cur?.id === fx.id ? null : cur)), fs.spotMs + FS_SLASH_MS);
    }

    // Combat strike choreography: each attacker strikes in turn (STRIKE_STAGGER_MS apart); its slash / shield-pop / shake
    // land at the lunge's impact moment. (lastCombat, not combat: blocks never persist during combat_block.)
    if (resolved) {
      const defenderShield = document.querySelector(`[data-player="${opponentOf(before.active)}"]`);
      const spawnSlash = (el: Element | null) => {
        if (!el) return;
        const r = el.getBoundingClientRect();
        const id = dmgId.current++;
        setSlashes((s) => [...s, { id, x: r.left + r.width / 2, y: r.top + r.height / 2 }]);
        later(() => setSlashes((s) => s.filter((n) => n.id !== id)), 600);
      };
      const spawnBlock = (el: Element | null) => {
        if (!el) return;
        const r = el.getBoundingClientRect();
        setBlockFx((b) => [...b, { id: dmgId.current++, x: r.left + r.width / 2, y: r.top + r.height / 2 }]);
      };
      resolved.attackers.forEach((atk, i) => {
        const blk = resolved.blockerByAtk[atk];
        later(() => {
          // re-query at strike time: dying cards are still in the DOM (exit fade)
          const atkEl = stackEl(atk);
          if (blk) {
            lungeTo(atkEl, stackEl(blk)); // clash with the blocker
            later(() => {
              shakeEl(stackEl(blk));
              spawnSlash(stackEl(blk));
              spawnBlock(stackEl(blk)); // shield-pop so the block reads clearly
            }, IMPACT_MS);
          } else {
            lungeTo(atkEl, defenderShield); // straight at the player
            later(() => {
              spawnSlash(defenderShield);
              document
                .querySelector('.board')
                ?.animate(
                  [
                    { transform: 'translateY(0)' },
                    { transform: 'translateY(6px)' },
                    { transform: 'translateY(-4px)' },
                    { transform: 'translateY(0)' },
                  ],
                  { duration: 260, easing: 'ease-out' },
                );
              setFaceFlash((f) => f + 1);
            }, IMPACT_MS);
          }
        }, resolved.lungeAt[i]);
      });
    }

    // A creature left the battlefield (destroyed): it falls the way its cause says, when its cause lands (see fxCues).
    for (const sp of plan.lastBreaths) useGame.getState().pushSpotlight(sp);
    for (const d of plan.deaths) {
      const c = d.card;
      // Killed in combat: strike lands -> cracks (DEATH_CRACK_MS) -> pulverized (DEATH_DUST_MS).
      // The card itself is held on the board until the pieces appear (Board's exit delay).
      if (d.inCombat) {
        const impactAt = d.delay;
        const cid = dmgId.current++;
        later(() => {
          const el = stackEl(c.iid);
          if (!el) return;
          setCracks((k) => [...k, { id: cid, el }]);
          later(() => setCracks((k) => k.filter((x) => x.id !== cid)), DEATH_CRACK_MS + 60);
        }, impactAt);
        later(() => {
          const card = document.querySelector<HTMLElement>(`[data-iid="${c.iid}"]`);
          if (!card) return;
          const b = card.getBoundingClientRect(); // live: an attacker may have lunged
          setCrumbles((cr) => [
            ...cr,
            {
              id: cid,
              x: b.left + b.width / 2,
              y: b.top + b.height / 2,
              w: card.offsetWidth,
              h: card.offsetHeight,
              art: getDef(c.def).art,
              rot: c.tapped ? 90 : 0,
            },
          ]);
          later(() => setCrumbles((cr) => cr.filter((x) => x.id !== cid)), DEATH_DUST_MS + 100);
        }, impactAt + DEATH_CRACK_MS);
        continue;
      }
      const r = creatureRects.current[c.iid];
      if (!r) continue;
      const fx = { id: dmgId.current++, x: r.x, y: r.y, style: d.style };
      if (d.delay) later(() => setDestroys((ds) => [...ds, fx]), d.delay);
      else setDestroys((ds) => [...ds, fx]);
      // fire (DestroyFx) removes itself via onDone; debris/wither are one-shot
      // framer sequences, so auto-clear them after they finish playing.
      if (fx.style !== 'fire') {
        later(() => setDestroys((ds) => ds.filter((x) => x.id !== fx.id)), d.delay + 1700);
      }
    }

    // Record current creature positions for next time (used when they die).
    const rects: Record<string, { x: number; y: number }> = {};
    for (const pid of players) {
      for (const c of game.players[pid].battlefield) {
        if (!isCreature(c)) continue;
        const el = document.querySelector(`[data-iid="${c.iid}"]`);
        if (el) {
          const b = el.getBoundingClientRect();
          rects[c.iid] = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        }
      }
    }
    creatureRects.current = rects;
  }, [game, later, clearAll, showCue, flushCues]);

  useEffect(() => {
    if (!spellFx) return;
    const t = setTimeout(() => setSpellFx(null), 1400); // one-shot burst + afterglow
    return () => clearTimeout(t);
  }, [spellFx]);

  const removeBurst = (id: number) => setBursts((b) => b.filter((x) => x.id !== id));
  const removeDestroy = (id: number) => setDestroys((d) => d.filter((x) => x.id !== id));
  const removeLandAbsorb = useCallback(
    (id: number) => setLandAbsorbs((la) => la.filter((x) => x.id !== id)),
    [],
  );
  // Stable refs so ProjectileFx's animation effect doesn't restart on every BoardFx
  // re-render (which happens repeatedly during a cast as other fx state updates).
  const removeProjectile = useCallback(
    (id: number) => setProjectiles((p) => p.filter((x) => x.id !== id)),
    [],
  );
  const onProjectileImpact = useCallback((p: Projectile) => {
    if (p.kind === 'shuriken') {
      // metallic hit: a quick slash spark, not a fireball burst
      const id = dmgId.current++;
      setSlashes((s) => [...s, { id, x: p.toX, y: p.toY }]);
      later(() => setSlashes((s) => s.filter((n) => n.id !== id)), 600);
      return;
    }
    if (p.kind === 'fist') {
      // A punch lands big: ember burst, oversized shockwaves, and the whole board takes the blow.
      setBursts((b) => [...b, { id: burstId.current++, x: p.toX, y: p.toY, color: '#ff8a33', n: 60 }]);
      setSpellFx({ id: dmgId.current++, theme: p.theme, x: p.toX, y: p.toY, big: true });
      impactShake(document.querySelector('.board'));
      return;
    }
    setSpellFx({ id: dmgId.current++, theme: p.theme, x: p.toX, y: p.toY });
  }, [later]);

  return (
    <>
      <Suspense fallback={null}>
        <VfxCanvas bursts={bursts} onDone={removeBurst} />
      </Suspense>

      {faceFlash > 0 && <div key={faceFlash} className="face-flash" />}

      {fsFx && <FirstStrikeFx key={fsFx.id} side={fsFx.side} />}

      {charges.map((c) => (
        <ChargeFx key={c.id} x={c.x} y={c.y} theme={c.theme} ms={c.ms} />
      ))}

      {slashes.map((s) => (
        <SlashFx key={s.id} x={s.x} y={s.y} />
      ))}

      {dusts.map((d) => (
        <SmashDustFx key={d.id} x={d.x} y={d.y} />
      ))}

      {blockFx.map((b) => (
        <motion.img
          key={b.id}
          className="block-fx"
          src="/ui/shield.png"
          alt=""
          draggable={false}
          // x/y stay -50% (centering) so framer's transform doesn't break it; scale/opacity animate.
          style={{ left: b.x, top: b.y }}
          initial={{ opacity: 0, scale: 0.3, x: '-50%', y: '-50%' }}
          animate={{ opacity: [0, 1, 1, 0], scale: [0.3, 1.35, 1.1, 1], x: '-50%', y: '-50%' }}
          transition={{ duration: 0.7, times: [0, 0.25, 0.6, 1], ease: 'easeOut' }}
          onAnimationComplete={() => setBlockFx((f) => f.filter((x) => x.id !== b.id))}
        />
      ))}

      {destroys.map((d) =>
        d.style === 'debris' ? (
          <DebrisFx key={d.id} x={d.x} y={d.y} />
        ) : d.style === 'wither' ? (
          <WitherFx key={d.id} x={d.x} y={d.y} />
        ) : (
          <DestroyFx key={d.id} x={d.x} y={d.y} onDone={() => removeDestroy(d.id)} />
        ),
      )}

      {cracks.map((k) => createPortal(<CrackFx key={k.id} />, k.el))}
      {crumbles.map((d) => (
        <DustFx key={d.id} x={d.x} y={d.y} w={d.w} h={d.h} art={d.art} rot={d.rot} />
      ))}

      {smokes.map((s) => (
        <SmokeFx key={s.id} x={s.x} y={s.y} color={s.color} ms={s.ms} />
      ))}

      {siphons.map((s) => (
        <SoulSiphonFx key={s.id} x={s.x} y={s.y} ms={s.ms} />
      ))}

      {landAbsorbs.map((fx) => (
        <LandAbsorbFx key={fx.id} fx={fx} onDone={removeLandAbsorb} />
      ))}

      {projectiles.map((p) => (
        <ProjectileFx key={p.id} fx={p} onImpact={onProjectileImpact} onDone={removeProjectile} />
      ))}

      {zoneFx.map((z) => (
        <ZoneFx key={z.id} kind={z.kind} card={z.card} side={z.side} ms={z.ms} />
      ))}

      <AnimatePresence>
        {spellFx && (
          <SpellImpactFx key={spellFx.id} x={spellFx.x} y={spellFx.y} theme={spellFx.theme} big={spellFx.big} />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {dmgNums.map((n) => (
          <motion.div
            key={n.id}
            className="dmg-float"
            style={{ left: n.x, top: n.y }}
            initial={{ opacity: 0, y: 0, scale: 0.6 }}
            animate={{ opacity: [0, 1, 1, 0], y: -46, scale: 1, x: [0, -5, 5, -3, 0] }}
            transition={{ duration: 0.9, times: [0, 0.15, 0.7, 1] }}
            onAnimationComplete={() => setDmgNums((d) => d.filter((x) => x.id !== n.id))}
          >
            -{n.amt}
          </motion.div>
        ))}
      </AnimatePresence>

      <AnimatePresence>
        {statFloats.map((f) => (
          <motion.div
            key={f.id}
            className={'stat-float ' + (f.up ? 'up' : 'down')}
            // same drift-down-and-fade as the "Mana +1" float (x stays -50% to center).
            style={{ left: f.x, top: f.y }}
            initial={{ opacity: 0, y: -6, x: '-50%' }}
            animate={{ opacity: [0, 1, 1, 0], y: [-6, 2, 24, 40], x: '-50%' }}
            transition={{ duration: 1, times: [0, 0.18, 0.7, 1], ease: 'easeIn' }}
            onAnimationComplete={() => setStatFloats((s) => s.filter((x) => x.id !== f.id))}
          >
            {f.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </>
  );
}

// Spell -> impact color theme (pure framer-motion burst; no spritesheets).
const SPELL_FX: Record<string, SpellTheme> = {
  cinderbolt: { core: '#fff3d6', glow: '#ff9a3c', ring: '#ff5a2a' },
  scorch: { core: '#ffe8c8', glow: '#ff7433', ring: '#e0392b' },
  pyroblast: { core: '#fff0d0', glow: '#ff8433', ring: '#d92f1f' },
  insight: { core: '#f0f8ff', glow: '#6aa9ff', ring: '#3d7fd6' },
  wild_growth: { core: '#eaffe8', glow: '#7fd46a', ring: '#3f9e4d' },
  soothe: { core: '#eafff4', glow: '#54c98a', ring: '#2f9e6a' },
  overgrowth: { core: '#eaffe8', glow: '#7fd46a', ring: '#3f9e4d' },
  default: { core: '#fff8dc', glow: '#ffd36a', ring: '#d9b65a' },
};

// Smoke-telegraph color per spell (Grasp = violet, Withering = green).
const SMOKE_COLOR: Record<string, string> = {
  grasp_from_grave: '#9a5cff',
  withering_touch: '#6ad46a',
  default: '#9a5cff',
};

// --- combat strike animation helpers (imperative, conflict-free with framer) ---
function stackEl(iid: string): HTMLElement | null {
  return document.querySelector(`[data-iid="${iid}"]`)?.closest('.stack') ?? null;
}
function lungeTo(from: HTMLElement | null, to: Element | null) {
  if (!from || !to) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  // Wind-up: float up and rock BACK (away from the target), hold for a beat to build
  // momentum, then strike forward. Impact lands at IMPACT_MS (see fxTiming).
  const dist = Math.hypot(dx, dy) || 1;
  const back = Math.min(30, dist * 0.16);
  const bx = (-dx / dist) * back;
  const by = (-dy / dist) * back - 10; // -10: the float
  const prevZ = from.style.zIndex;
  from.style.zIndex = '30'; // above its neighbours while it moves
  const move = from.animate(
    [
      { transform: 'translate(0,0) scale(1)', offset: 0 },
      { transform: `translate(${bx}px, ${by}px) scale(1.08)`, offset: 0.33, easing: 'ease-in-out' },
      { transform: `translate(${bx * 1.15}px, ${by - 2}px) scale(1.1)`, offset: 0.45, easing: 'cubic-bezier(.55,0,.9,.45)' },
      { transform: `translate(${dx * 0.45}px, ${dy * 0.45}px) scale(1.04)`, offset: WINDUP_MS / ATTACK_MS + 150 / ATTACK_MS },
      { transform: 'translate(0,0) scale(1)', offset: 1 },
    ],
    { duration: ATTACK_MS, easing: 'cubic-bezier(.3,.85,.3,1)' },
  );
  move.onfinish = move.oncancel = () => {
    from.style.zIndex = prevZ;
  };
}
// The Adept's card jabs at its target: rock back, snap forward most of the way, hold a beat, settle.
// WAAPI on the `.stack` wrapper (framer owns the card's own transform), lifted above its neighbours while it moves.
function punchTo(from: HTMLElement | null, to: Element | null) {
  if (!from || !to) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  const dist = Math.hypot(dx, dy) || 1;
  const back = Math.min(16, dist * 0.08);
  const prevZ = from.style.zIndex;
  from.style.zIndex = '30';
  const move = from.animate(
    [
      { transform: 'translate(0,0) scale(1)', offset: 0 },
      { transform: `translate(${(-dx / dist) * back}px, ${(-dy / dist) * back}px) scale(0.95)`, offset: 0.2, easing: 'cubic-bezier(.5,0,.9,.4)' },
      { transform: `translate(${dx * 0.4}px, ${dy * 0.4}px) scale(1.14)`, offset: 0.42 },
      { transform: `translate(${dx * 0.36}px, ${dy * 0.36}px) scale(1.12)`, offset: 0.55 },
      { transform: 'translate(0,0) scale(1)', offset: 1 },
    ],
    { duration: PUNCH_MS, easing: 'ease-out' },
  );
  move.onfinish = move.oncancel = () => {
    from.style.zIndex = prevZ;
  };
}
// The whole board takes a hard hit: a few big decaying jolts (the fist's impact).
function impactShake(el: Element | null) {
  el?.animate(
    [
      { transform: 'translate(0,0)' },
      { transform: 'translate(-11px, 6px)', offset: 0.12 },
      { transform: 'translate(10px, -7px)', offset: 0.28 },
      { transform: 'translate(-7px, 4px)', offset: 0.46 },
      { transform: 'translate(5px, -2px)', offset: 0.64 },
      { transform: 'translate(-2px, 1px)', offset: 0.82 },
      { transform: 'translate(0,0)' },
    ],
    { duration: 460, easing: 'ease-out' },
  );
}
function shakeEl(el: HTMLElement | null) {
  if (!el) return;
  el.animate(
    [
      { transform: 'translate(0,0)' },
      { transform: 'translate(-4px,2px)' },
      { transform: 'translate(4px,-2px)' },
      { transform: 'translate(-2px,1px)' },
      { transform: 'translate(0,0)' },
    ],
    { duration: 260, easing: 'ease-out' },
  );
}
// Pre-cast charge shake: amplitude AND frequency both ramp up over `ms` (a chirp),
// so the screen visibly rattles harder and faster the longer the charge builds.
function chargeShake(el: Element | null, ms: number, maxPx = 10) {
  if (!el) return;
  const steps = Math.max(24, Math.round(ms / 35));
  const frames: Keyframe[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const amp = maxPx * t * t; // amplitude ramps up (faster growth near the end)
    const freq = 3 + t * 10; // frequency ramps up too
    const angle = freq * t * Math.PI * 2;
    const dx = Math.sin(angle) * amp + (Math.random() - 0.5) * amp * 0.4;
    const dy = Math.cos(angle * 1.3) * amp * 0.55 + (Math.random() - 0.5) * amp * 0.3;
    frames.push({ transform: `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)` });
  }
  frames.push({ transform: 'translate(0,0)' }); // settle exactly as the bolt fires
  el.animate(frames, { duration: ms, easing: 'linear' });
}
