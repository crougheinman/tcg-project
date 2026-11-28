import { useEffect, useMemo, useRef, useState } from 'react';
import { combatImpactDelays } from './firstStrike';
import { DEATH_CRACK_MS, DEATH_DUST_MS } from './fxTiming';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import { useGame } from '../store/gameStore';
import { getDef } from '../cards/cards';
import { actorOf, availableMana, canAttack, canBlock, isEquipment, hasKeyword, isCreature, isLand } from '../engine/rules';
import type { Action, CardInstance, PlayerId } from '../engine/types';
import { opponentOf } from '../engine/types';
import { CardView } from './CardView';
import { playOptions } from './playOptions';
import { liveAttackers } from './blockSelection';
import { attackDraggable as canDragAttack, creatureTargetable, handView, playerTargetable, type Ctx, type Effect } from './interaction';
import { useInteraction } from './useInteraction';
import { useBoardHold } from './useBoardHold';
import { useAutopilot } from './useAutopilot';
import { BlockLines, type BlockLine } from './BlockLines';
import { CardPreview } from './CardPreview';
import { HoverCtx } from './hover';
import { PhaseBar } from './PhaseBar';
import { Rulebook } from './Rulebook';
import { HelpLink } from './HelpLink';
import type { HelpPageId } from '../rulebook/content';
import { ZoneViewer } from './ZoneViewer';
import { ScryPrompt } from './ScryPrompt';
import { CastOptions } from './CastOptions';
import { BoardFx } from './BoardFx';
import { CastSpotlight } from './CastSpotlight';
import { warmIaijutsuClip } from './cinematics';
import { PhaseBanner } from './PhaseBanner';
import { CombatTallyChip } from './CombatTallyChip';
import { attackTally, blockTally } from './combatTally';
import { MAX_MULLIGANS, OPENING_HAND } from '../engine/state';
import { PlayerBar } from './PlayerBar';
import { ResultScreen } from './ResultScreen';
import { CoachBubble, type Tip } from './GuideCoach';
import { ActionLog } from './ActionLog';
import { ChatDock } from './ChatDock';
import { humanize } from './boardLog';

/** What a pending enter effect does to the creature you tap, in words (Whipflash hits it, a bounce sends it home). */
function enterVerbFor(defId: string): string {
  const eff = getDef(defId).onEnter;
  if (eff?.type === 'bounce') return "to return it to its owner's hand";
  return `to deal ${eff?.type === 'damage' ? eff.amount : 1} damage to it`;
}

export function Board() {
  const live = useGame((s) => s.game)!;
  // The board hold (a phase banner plays before the board catches up) lives in useBoardHold.
  const { game, held, cardsLocked, lock } = useBoardHold(live);
  const mode = useGame((s) => s.mode);
  const myId = useGame((s) => s.myId);
  const dispatch = useGame((s) => s.dispatch);
  const toMenu = useGame((s) => s.toMenu);
  const abortMatch = useGame((s) => s.abortMatch);
  const playAgain = useGame((s) => s.playAgain);
  const forfeit = useGame((s) => s.forfeit);
  const error = useGame((s) => s.error);
  const peerStale = useGame((s) => s.peerStale);
  const clearError = useGame((s) => s.clearError);

  const [menuOpen, setMenuOpen] = useState(false); // burger menu modal
  const [confirmAbort, setConfirmAbort] = useState(false); // abort confirmation
  const [rulesOpen, setRulesOpen] = useState(false); // the Field Manual (controlled Rulebook)
  const [helpPage, setHelpPage] = useState<string | undefined>(); // the manual page a "?" link asked for (undefined = the first page)
  const openHelp = (page: HelpPageId) => {
    setHelpPage(page);
    setRulesOpen(true);
  };
  const guided = useGame((s) => s.guided);
  const depth = useGame((s) => s.depth);
  const setDepth = useGame((s) => s.setDepth);
  const showLog = useGame((s) => s.showLog);
  const setShowLog = useGame((s) => s.setShowLog);
  const shareStats = useGame((s) => s.shareStats);
  const setShareStats = useGame((s) => s.setShareStats);
  const muted = useGame((s) => s.muted);
  const setMuted = useGame((s) => s.setMuted);
  const setGuided = useGame((s) => s.setGuided);
  const [hushed, setHushed] = useState<Set<string>>(new Set()); // per-session dismissed tips
  const [atkDrag, setAtkDrag] = useState<string | null>(null); // the creature being dragged toward the enemy
  const [hovered, setHovered] = useState<CardInstance | null>(null);
  // The action buttons (Go to Combat, End Turn, Attack, Confirm Blocks...) are drawn from the HELD state while a phase banner plays, but
  // dispatch against the live one. A quick second tap on "Go to Combat" therefore hit the same button again and skipped the attack
  // step. While the board is held they do nothing, as the cards do (and look dimmed: `.board.holding`).
  const act = (a: Action) => {
    if (held) return;
    dispatch(a);
  };
  useEffect(() => {
    warmIaijutsuClip(live); // the Iaijutsu film's clip is fetched once, as soon as a deck holds the card
  }, [live]);
  // A click on a summoning-sick creature: it shakes its head and sheds a tear (n re-keys the tear
  // so a second click replays it).
  const [denied, setDenied] = useState<{ iid: string; n: number } | null>(null);
  // Haste creatures that entered THIS turn wear a "Can Attack" tag until the end phase.
  const [hasteIids, setHasteIids] = useState<Set<string>>(new Set());
  const seenIids = useRef<Set<string> | null>(null); // null until the first look, so the opening board isn't tagged
  const hasteTurn = useRef(game.turn);
  useEffect(() => {
    const now = new Set<string>();
    const fresh: string[] = [];
    for (const pid of ['A', 'B'] as PlayerId[])
      for (const c of game.players[pid].battlefield) {
        if (!isCreature(c)) continue;
        now.add(c.iid);
        if (seenIids.current && !seenIids.current.has(c.iid) && hasKeyword(c, 'haste')) fresh.push(c.iid);
      }
    seenIids.current = now;
    const newTurn = hasteTurn.current !== game.turn;
    hasteTurn.current = game.turn;
    setHasteIids((prev) => {
      if (game.phase === 'end' || newTurn) return prev.size ? new Set() : prev; // the effect ends with the turn's last phase
      const next = new Set([...prev].filter((i) => now.has(i)));
      for (const i of fresh) next.add(i);
      return next.size === prev.size && [...next].every((i) => prev.has(i)) ? prev : next;
    });
  }, [game]);

  const denyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(denyTimer.current), []);

  function denyTired(iid: string) {
    setDenied((d) => ({ iid, n: (d?.n ?? 0) + 1 }));
    clearTimeout(denyTimer.current);
    denyTimer.current = setTimeout(() => setDenied(null), 1500);
    // Horizontal head-shake on the stack (imperative: framer owns the card's transform).
    const stack = document.querySelector(`[data-iid="${iid}"]`)?.closest('.stack') as HTMLElement | null;
    if (stack && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      stack.animate(
        [0, -8, 8, -6, 6, -3, 3, 0].map((x) => ({ transform: `translateX(${x}px)` })),
        { duration: 440, easing: 'ease-out' },
      );
    }
  }

  // Lock page scroll to this screen only — the board owns the viewport, while
  // menus / deck-select / rulebook keep their normal scrolling.
  useEffect(() => {
    document.body.classList.add('in-game');
    return () => document.body.classList.remove('in-game');
  }, []);

  // Click anywhere outside the preview card dismisses it. Needed on touch/hybrid
  // devices where a tap fires mouseenter (opening the preview) but never mouseleave,
  // so it would otherwise stay stuck open. Defer the listener one tick so the tap
  // that opened the preview doesn't immediately close it.
  useEffect(() => {
    if (!hovered) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as Element).closest('.pcard')) setHovered(null);
    };
    const id = window.setTimeout(() => document.addEventListener('click', close), 0);
    return () => {
      clearTimeout(id);
      document.removeEventListener('click', close);
    };
  }, [hovered]);

  const dragBounds = useRef<HTMLDivElement>(null);

  // Deck / graveyard viewer.
  const [zone, setZone] = useState<'deck' | 'graveyard' | 'oppGraveyard' | null>(null);

  // Drag a hand card onto the battlefield to play it.
  const [dragActive, setDragActive] = useState(false);
  const myFieldRef = useRef<HTMLDivElement>(null);
  function dropPlay(inst: CardInstance, point: { x: number; y: number }) {
    const field = myFieldRef.current;
    if (!field || cardsLocked) return;
    const r = field.getBoundingClientRect();
    const inside = point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom;
    if (!inside) return;
    const def = getDef(inst.def);
    if (def.type === 'land') dispatch({ type: 'playLand', iid: inst.iid });
    else if (def.type === 'creature') dispatch({ type: 'castCreature', iid: inst.iid });
    else if (def.type === 'equipment') dispatch({ type: 'castEquipment', iid: inst.iid });
    // sorceries need a target — keep using click/targeting for those
  }

  // Announce each new log entry as a transient center banner.
  const [announce, setAnnounce] = useState<{ id: number; text: string; ms?: number } | null>(null);
  const prevLogLen = useRef(game.log.length);
  const announceId = useRef(0);
  useEffect(() => {
    if (game.log.length > prevLogLen.current) {
      const last = game.log[game.log.length - 1];
      // Land plays get no banner — the mana-orb animation already tells the story. Turn changes get none
      // either: the phase banner (PhaseBanner) announces whose turn it is.
      if (!/ plays /.test(last) && !/^Turn \d+/.test(last)) {
        setAnnounce({ id: announceId.current++, text: humanize(last, myId) });
      }
    }
    prevLogLen.current = game.log.length;
  }, [game, myId]);
  useEffect(() => {
    if (!announce) return;
    // Guided mode: hold every banner ~1.6x longer so learners can actually read
    // what just happened (opponent attacks, spells, triggers, ...).
    const hold = (announce.ms ?? 1800) * (guided ? 1.6 : 1);
    const t = setTimeout(() => setAnnounce(null), hold);
    return () => clearTimeout(t);
  }, [announce, guided]);

  // The two moves made for the player when there is nothing to decide (skip a combat with nothing to attack with, let damage through
  // when nothing can block): autopilot.ts says what, this plays it. (After the log-announce effect on purpose: effects run in order
  // and the last notice wins.)
  useAutopilot(game, mode, myId, guided, dispatch, (text, ms) => setAnnounce({ id: announceId.current++, text, ms }));

  // Announce when an attack gets blocked — easy to miss otherwise, especially for
  // the attacker (the engine resolves the block silently). Runs after the
  // log-announce effect so the block banner wins for that frame.
  const prevForBlock = useRef(live);
  // A creature killed in combat stays on the board until its strike lands (then fades under the death
  // fx): the exit below waits for its entry here. Read during render, while the ref still holds the
  // previous state, so it is ready by the render that removes the card.
  const impactDelays = useMemo(() => combatImpactDelays(prevForBlock.current, live), [live]);
  useEffect(() => {
    const before = prevForBlock.current;
    prevForBlock.current = live;
    if (before === live) return;
    if (before.phase !== 'combat_block' || live.phase !== 'end') return;
    const n = Object.keys(live.lastCombat?.blocks ?? {}).length; // resolved blocks
    if (n === 0) return; // nothing was blocked
    const suffix = n > 1 ? `${n} attackers` : 'the attack';
    const text =
      mode === 'hotseat'
        ? `🛡 ${suffix.charAt(0).toUpperCase() + suffix.slice(1)} blocked`
        : before.active === myId
          ? `🛡 Your attack was blocked!`
          : `🛡 You blocked ${suffix}!`;
    setAnnounce({ id: announceId.current++, text, ms: 2400 });
  }, [live, myId, mode]);

  const actor: PlayerId = actorOf(game); // never re-inline the combat_block ternary
  const localId: PlayerId = mode === 'hotseat' ? actor : myId;
  const liveLocal: PlayerId = mode === 'hotseat' ? actorOf(live) : myId;
  const oppId = opponentOf(localId);
  const canAct = !game.winner && (mode === 'hotseat' || actor === myId);
  const myTurnToAct = canAct && actor === localId;

  const me = game.players[localId];
  const opp = game.players[oppId];
  // What I may do with each card right now, asked of the engine (`legalActions`): see playOptions.ts. Empty when it is not my move.
  const opts = useMemo(() => playOptions(game, localId), [game, localId]);
  // What the player is in the middle of (a spell waiting for its target, cycle / ability / equip / ninjutsu picks, the attackers
  // chosen, the blocks planned) is one state machine, interaction.ts; it returns effects and this performs them.
  const ctx: Ctx = { game, localId, myTurnToAct, cardsLocked, opts };
  const perform = (e: Effect) => {
    if (e.kind === 'dispatch') dispatch(e.action);
    else if (e.kind === 'act') act(e.action);
    else if (e.kind === 'announce') setAnnounce({ id: announceId.current++, text: e.text, ms: e.ms });
    else denyTired(e.iid);
  };
  const [ix, send] = useInteraction(ctx, perform);
  const aiming = ix.mode.kind === 'castTarget'; // a spell is waiting for its target
  const cycleMode = ix.mode.kind === 'cycle';
  const abilityMode = ix.mode.kind === 'ability';
  const equipIid = ix.mode.kind === 'equip' ? ix.mode.iid : null;
  const ninjaIid = ix.mode.kind === 'ninjutsu' ? ix.mode.ninja : null;
  const attackers = useMemo(() => new Set(ix.attackers), [ix.attackers]);
  const blocks = ix.blocks;
  const pendingBlocker = ix.pending;
  // A new situation (phase, turn, whose move) wipes the picks; a creature dragged onto the enemy's board arrives picked (see dropAttack).
  useEffect(() => {
    send({ type: 'situation' });
    setHovered(null); // hovered card may have left play
    // Deliberately keyed on the situation only: listing `game.players` would wipe the player's selection after every action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.phase, game.turn, game.active]);
  // Whatever stopped being true because the game moved on (cycle / ability / equip picks, a planned block whose creature died) is
  // dropped; the machine hands back the same state when nothing changed.
  useEffect(() => {
    send({ type: 'sync' });
  }, [game, ix, myTurnToAct, opts, send]);
  // Hide the hover preview while choosing a spell/trigger target (it blocks the prompt).
  useEffect(() => {
    if (aiming || game.pending) setHovered(null);
  }, [aiming, game.pending]);

  // Drag one of your ready creatures from your board onto the enemy's board: go to combat with it already picked as the attacker.
  // Only creatures that can attack right now are draggable (not tapped, not summoning sick), and only in your Main phase.
  const attackDraggable = (c: CardInstance, side: PlayerId) => canDragAttack(ix, ctx, c, side);
  function dropAttack(c: CardInstance, point: { x: number; y: number }) {
    const zone = document.querySelector('.player-zone.opp');
    if (!zone || !attackDraggable(c, localId)) return;
    const r = zone.getBoundingClientRect();
    if (point.x < r.left || point.x > r.right || point.y < r.top || point.y > r.bottom) return;
    send({ type: 'armAttack', iid: c.iid });
    dispatch({ type: 'advance' }); // main1 -> combat_attack
    if (useGame.getState().game?.phase !== 'combat_attack') send({ type: 'disarmAttack' }); // refused
  }
  const attackingIids = new Set(game.combat?.attackers ?? []);

  // Is there any reason to show combat option buttons? Hide them otherwise.
  const canAnyAttack = game.players[game.active].battlefield.filter(isCreature).some(canAttack);
  const canAnyBlock = game.players[opponentOf(game.active)].battlefield.some(
    (c) => isCreature(c) && !c.tapped,
  );

  // Block step, you defending: the live attackers drive the "who can block what" cues.
  const inBlock = game.phase === 'combat_block' && myTurnToAct && !game.winner && !game.pending; // (a paused Ninjutsu window belongs to the ATTACKER, who is not planning blocks)
  const liveAtk = inBlock ? liveAttackers(game) : [];

  // Guided mode: pick the ONE tip that matches the current situation (priority order).
  // Teaches core MTG-style flow: lands -> mana -> creatures -> attack -> block.
  function coachTip(): Tip | null {
    if (!guided || game.winner || forfeit) return null;
    if (game.pending?.kind === 'sacrifice' && myTurnToAct)
      return {
        key: 'sacrifice',
        sel: '.player-zone.me .row.creatures',
        text: `✦ ${triggerName}! You must sacrifice a creature. Tap one of yours to give it up.`,
        place: 'above',
      };
    if (game.pending?.kind === 'enter' && myTurnToAct)
      return {
        key: 'trigger',
        sel: '.player-zone.opp .row.creatures',
        text: `✦ ${triggerName} triggered! Tap a creature ${game.pending ? enterVerbFor(game.pending.def) : ''}.`,
        place: 'below',
      };
    if (aiming)
      return {
        key: 'target',
        sel: '.center',
        text: 'Aim the spell: tap a glowing creature (or an avatar) to hit it. Tap Cancel to back out.',
      };
    if (!myTurnToAct)
      return {
        key: 'wait',
        sel: '.player-zone.opp',
        text: "Opponent's turn — watch their plays. If they attack, you'll be asked to block.",
        place: 'below',
      };
    switch (game.phase) {
      case 'main1': {
        if (!me.landPlayedThisTurn && me.hand.some(isLand))
          return {
            key: 'land',
            sel: '.player-dock .hand',
            text: 'Play a land: tap one in your hand. Lands make mana ◈, and mana pays for cards. One land per turn.',
          };
        if (me.hand.some(canPlay))
          return {
            key: 'cast',
            sel: '.player-dock .hand',
            text: 'Cast a card: tap or drag it onto the battlefield. The orb number is its mana cost.',
          };
        return {
          key: 'combatgo',
          sel: '.center',
          text: 'Nothing castable? Head to Combat to attack with your creatures. Or just End Turn to skip combat.',
        };
      }
      case 'combat_attack': {
        if (!canAnyAttack) return null; // auto-skip banner already explains
        if (attackers.size === 0)
          return {
            key: 'pick-attackers',
            sel: '.player-zone.me .row.creatures',
            text: 'Tap the creatures you want to attack with — attackers deal their ⚔ power to the opponent.',
          };
        return {
          key: 'confirm-attack',
          sel: '.center',
          text: 'Ready! Press Attack to send them in. Unblocked attackers hit the opponent’s life.',
        };
      }
      case 'combat_block': {
        if (!canAnyBlock) return null; // auto-resolve banner already explains
        if (pendingBlocker)
          return {
            key: 'pick-victim',
            sel: '.player-zone.opp .row.creatures',
            text: 'Now tap the attacking creature you want it to block.',
            place: 'below',
          };
        return {
          key: 'pick-blockers',
          sel: '.player-zone.me .row.creatures',
          text: 'Defend! Tap one of your creatures to block — it takes the hit instead of you.',
        };
      }
      case 'end':
        return {
          key: 'end-turn',
          sel: '.center',
          text: 'Press End Turn. Next turn you untap, draw a card, and get fresh mana.',
        };
    }
    return null;
  }
  const tip = coachTip();
  // During the block step: does the defender hold a castable instant? (drives the
  // "…or cast an instant" hint and the green card glow). canPlay is hoisted below.
  const instantInHand =
    game.phase === 'combat_block' &&
    me.hand.some((c) => (getDef(c.def).type === 'instant' || hasKeyword(c, 'flash')) && canPlay(c));

  // ---- click handlers: every tap goes to the interaction machine (`send`) ----

  // Is this hand card playable right now (turn, phase, mana, land-drop, targets)? The engine decides (playOptions).
  function canPlay(c: CardInstance): boolean {
    return opts.playable.has(c.iid);
  }

  // Cycling: in your own main phase, with nothing pending, if you can pay the card's cycling cost
  function canCycle(c: CardInstance): boolean {
    return opts.cyclable.has(c.iid);
  }
  const anyCyclable = me.hand.some(canCycle);

  // Activated abilities: one of my creatures, in my own main phase, whose cost I can pay now
  function canActivate(c: CardInstance): boolean {
    return opts.activatable.has(c.iid);
  }
  const anyActivatable = me.battlefield.some(canActivate);

  // Equipment: one of MY equipment in play that I can pay to attach now; tap it, then the creature to put it on
  const canEquip = (c: CardInstance) => opts.equippable.has(c.iid);

  // Unearth: a creature in my graveyard, in my own main phase, whose unearth cost I can pay
  function canUnearth(c: CardInstance): boolean {
    return opts.unearthable.has(c.iid);
  }

  // Can this graveyard card be cast from here right now (flashback: right timing, enough mana, untargeted)?
  function canFlashback(c: CardInstance): boolean {
    return opts.flashbackable.has(c.iid);
  }

  // Put the hover preview on the side opposite the hovered card so it never covers it.
  function previewSide(iid: string): 'left' | 'right' {
    const el = document.querySelector(`[data-iid="${iid}"]`);
    if (!el) return 'right';
    const r = el.getBoundingClientRect();
    return r.left + r.width / 2 < window.innerWidth / 2 ? 'right' : 'left';
  }

  // the equipment attached to creature `c` on `pid`'s side (for the tag on the creature)
  function equipmentOn(pid: PlayerId, c: CardInstance): CardInstance[] {
    return game.players[pid].battlefield.filter((e) => isEquipment(e) && e.attachedTo === c.iid);
  }

  // ---- render helpers ----

  const pendingBlockerCard = pendingBlocker
    ? (game.players[localId].battlefield.find((x) => x.iid === pendingBlocker) ?? null)
    : null;

  const blockedNow = new Set(Object.values(blocks));

  // Which "your move" cue a battlefield creature gets (CSS class on its stack):
  //   can-attack   attack step: your creatures that may attack, until picked
  //   can-block    block step: your untapped creatures that can block something, until used
  //   block-target block step, a blocker selected: the attackers it can legally take
  function stackNudge(c: CardInstance, side: PlayerId): string {
    if (!myTurnToAct) return '';
    if (game.phase === 'combat_attack') {
      return side === localId && !attackers.has(c.iid) && canAttack(c) ? ' can-attack' : '';
    }
    if (!inBlock) return '';
    if (side === localId) {
      return !pendingBlocker && !blocks[c.iid] && !c.tapped && liveAtk.some((a) => canBlock(c, a))
        ? ' can-block'
        : '';
    }
    return pendingBlockerCard &&
      liveAtk.some((a) => a.iid === c.iid) &&
      !blockedNow.has(c.iid) &&
      canBlock(pendingBlockerCard, c)
      ? ' block-target'
      : '';
  }

  // Curves: confirmed blocks, plus every attacker the selected blocker could still take.
  const blockLines: BlockLine[] = inBlock
    ? [
        ...Object.entries(blocks).map(([b, a]) => ({ from: b, to: a, kind: 'set' as const })),
        ...(pendingBlockerCard
          ? liveAtk
              .filter((a) => !blockedNow.has(a.iid) && canBlock(pendingBlockerCard, a))
              .map((a) => ({ from: pendingBlockerCard.iid, to: a.iid, kind: 'candidate' as const }))
          : []),
      ]
    : [];

  // A flyer can only be blocked by a flyer or a reach creature: say so on the card, and
  // say "unblockable" when nothing of yours can take it.
  function flyMark(c: CardInstance) {
    if (!inBlock || !attackingIids.has(c.iid) || !hasKeyword(c, 'flying')) return null;
    const takeable = me.battlefield.some((b) => isCreature(b) && !b.tapped && canBlock(b, c));
    return (
      <span className={'fly-mark' + (takeable ? '' : ' none')}>
        ✈ {takeable ? 'Reach only' : 'Unblockable'}
      </span>
    );
  }

  function permanents(pid: PlayerId, side: PlayerId, mine = false) {
    const p = game.players[pid];
    const lands = p.battlefield.filter(isLand);
    const creatures = p.battlefield.filter(isCreature);
    const gear = p.battlefield.filter(isEquipment);
    const blockerOf = (atkIid: string) =>
      Object.entries(blocks).find(([, a]) => a === atkIid)?.[0];
    return (
      <div
        className={'battlefield' + (mine && dragActive ? ' drop-active' : '') + (!mine && atkDrag ? ' attack-drop' : '')}
        ref={mine ? myFieldRef : undefined}
      >
        <div className="row creatures" data-focus-zone tabIndex={-1}>
          <AnimatePresence custom={impactDelays}>
            {creatures.map((c) => (
              <motion.div
                key={c.iid}
                className={'stack' + stackNudge(c, side) + (atkDrag === c.iid ? ' dragging' : '')}
                initial={false}
                custom={impactDelays}
                variants={{
                  out: (delays: Record<string, number>) => ({
                    opacity: 0,
                    scale: delays[c.iid] ? 0.94 : 0.85,
                    transition: {
                      // Killed in combat: impact -> crack (DEATH_CRACK_MS) -> pulverize (DEATH_DUST_MS) ->
                      // gone. The card is held whole through the hit and the cracking, and only disappears
                      // across the pulverize, finishing exactly when the pieces do (ShatterFx). Anything
                      // else fades slowly as before.
                      duration: delays[c.iid] ? DEATH_DUST_MS / 1000 : 1.8,
                      ease: delays[c.iid] ? 'linear' : 'easeIn',
                      delay: delays[c.iid] ? (delays[c.iid] + DEATH_CRACK_MS) / 1000 : 0,
                    },
                  }),
                }}
                exit="out"
              >
                <CardView
                  inst={c}
                  arena
                  selected={attackers.has(c.iid) || pendingBlocker === c.iid || !!blocks[c.iid]}
                  targetable={creatureTargetable(ix, ctx, c, side)}
                  // With a blocker waiting for its target, dim the attackers it cannot legally
                  // block (e.g. a flyer vs a ground creature) so that is clear BEFORE the tap.
                  dim={!!pendingBlockerCard && attackingIids.has(c.iid) && !canBlock(pendingBlockerCard, c)}
                  onClick={() => send({ type: 'creatureTap', iid: c.iid, side })}
                  draggable={attackDraggable(c, side)}
                  onDragChange={(on) => setAtkDrag(on ? c.iid : null)}
                  onDrop={(point) => dropAttack(c, point)}
                />
                {denied?.iid === c.iid && (
                  <span key={denied.n} className="deny-tear" aria-hidden>
                    <i />
                  </span>
                )}
                {equipmentOn(side, c).length > 0 && <span className="equip-tag">⚔ {equipmentOn(side, c).map((e) => getDef(e.def).name).join(' · ')}</span>}
                {c.unearthed && <span className="haste-tag">Unearthed</span>}
                {hasteIids.has(c.iid) && !c.unearthed && !attackingIids.has(c.iid) && <span className="haste-tag">Can Attack</span>}
                {attackingIids.has(c.iid) && <span className="combat-tag atk">ATK</span>}
                {side !== localId && flyMark(c)}
                {blockerOf(c.iid) && <span className="combat-tag blk">blocked</span>}
                <div className="attack-overlay">
                  <AnimatePresence>
                    {attackers.has(c.iid) && [
                      <motion.img
                        key="sword"
                        className="attack-sword"
                        src="/ui/sword.png"
                        alt="attacking"
                        draggable={false}
                        initial={{ opacity: 0, x: -22, y: 26, rotate: -75, scale: 0.7 }}
                        animate={{ opacity: 1, x: 0, y: 0, rotate: -26, scale: 1 }}
                        exit={{ opacity: 0, x: -22, y: 26, rotate: -75, scale: 0.7 }}
                        transition={{ type: 'spring', stiffness: 420, damping: 20 }}
                      />,
                      <motion.span
                        key="ready"
                        className="ready-box"
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 12 }}
                        transition={{ type: 'spring', stiffness: 480, damping: 24 }}
                      >
                        Ready to attack
                      </motion.span>,
                    ]}
                    {(pendingBlocker === c.iid || !!blocks[c.iid]) && [
                      <motion.img
                        key="shield"
                        className="attack-sword block"
                        src="/ui/shield.png"
                        alt="blocking"
                        draggable={false}
                        initial={{ opacity: 0, y: 28, scale: 0.6 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 28, scale: 0.6 }}
                        transition={{ type: 'spring', stiffness: 420, damping: 20 }}
                      />,
                      <motion.span
                        key="rblock"
                        className={'ready-box block' + (pendingBlocker === c.iid ? ' pending' : '')}
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 12 }}
                        transition={{ type: 'spring', stiffness: 480, damping: 24 }}
                      >
                        {pendingBlocker === c.iid ? 'Pick a target…' : 'Blocking'}
                      </motion.span>,
                    ]}
                  </AnimatePresence>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
          {gear.map((e) => {
            const holder = e.attachedTo ? creatures.find((c) => c.iid === e.attachedTo) : undefined;
            const mineE = side === localId;
            return (
              <div key={e.iid} className="equip-item">
                <CardView
                  inst={e}
                  onClick={mineE ? () => send({ type: 'equipTap', iid: e.iid }) : undefined}
                  greenGlow={mineE && (canEquip(e) || equipIid === e.iid)}
                  targetable={false}
                />
                <span className="equip-tag on">{holder ? `on ${getDef(holder.def).name}` : 'unattached'}</span>
              </div>
            );
          })}
          {creatures.length === 0 && gear.length === 0 && <span className="empty">no creatures</span>}
        </div>
        <div className="row lands">
          <AnimatePresence>
            {lands.map((c) => (
              <CardView key={c.iid} inst={c} targetable={false} />
            ))}
          </AnimatePresence>
        </div>
      </div>
    );
  }

  // The name of the enter-the-battlefield skill waiting on a target ("Whipflash"), for the prompts.
  // (a Scry / Loot / Ninjutsu decision may have no card behind it: its `def` is empty)
  const triggerName = game.pending?.def ? (getDef(game.pending.def).skill ?? getDef(game.pending.def).name) : '';
  // what the pending enter effect does to the creature you pick, in words (Whipflash hits it, a bounce sends it home)
  const enterVerb = game.pending?.kind === 'enter' ? enterVerbFor(game.pending.def) : '';
  const abilityBtn = anyActivatable ? (
    <button onClick={() => send({ type: 'startAbility' })} title="Use a creature's ability (mana, ping, heal...): tap this, then the creature">
      ✦ Ability
    </button>
  ) : null;
  const cycleBtn = anyCyclable ? (
    <button onClick={() => send({ type: 'startCycle' })} title="Pay a card's cycling cost and discard it from your hand to draw a card">
      ⟳ Cycle
    </button>
  ) : null;

  // The damage readout (attack: what the chosen attackers could deal; block: what is coming and what is left).
  const attackTotals = game.phase === 'combat_attack' && myTurnToAct ? attackTally(game, attackers) : null;
  const blockTotals = game.phase === 'combat_block' && myTurnToAct && !game.pending ? blockTally(game, blocks) : null;

  function actionButtons() {
    if (game.pending?.kind === 'sacrifice') {
      return myTurnToAct ? (
        <div className="actions">
          <span className="prompt">✦ {triggerName} — choose one of your creatures to sacrifice</span>
          <HelpLink page="effects" onOpen={openHelp} />
        </div>
      ) : (
        <div className="waiting">Opponent is choosing a creature to sacrifice…</div>
      );
    }
    if (game.pending?.kind === 'enter') {
      return myTurnToAct ? (
        <div className="actions">
          <span className="prompt">✦ {triggerName} — click a creature {enterVerb}</span>
        </div>
      ) : (
        <div className="waiting">Opponent resolving {triggerName}…</div>
      );
    }
    if (game.pending?.kind === 'ninjutsu') {
      return myTurnToAct ? (
        <div className="actions">
          <span className="prompt">✦ Ninjutsu — {ninjaIid ? 'tap one of your unblocked attackers to swap it out' : 'tap a ninja in your hand, or skip'}</span>
          <HelpLink page="ninjutsu" onOpen={openHelp} />
          <button onClick={() => send({ type: 'skipNinjutsu' })}>No ninjutsu</button>
        </div>
      ) : (
        <div className="waiting">Opponent is deciding on ninjutsu…</div>
      );
    }
    if (game.pending?.kind === 'scry') {
      return myTurnToAct ? (
        <div className="actions">
          <span className="prompt">✦ Scry — keep the top card or put it on the bottom</span>
          <HelpLink page="effects" onOpen={openHelp} />
        </div>
      ) : (
        <div className="waiting">Opponent is scrying…</div>
      );
    }
    if (game.pending?.kind === 'discard') {
      return myTurnToAct ? (
        <div className="actions">
          <span className="prompt">✦ Loot — tap a card in your hand to discard</span>
          <HelpLink page="effects" onOpen={openHelp} />
        </div>
      ) : (
        <div className="waiting">Opponent is looting…</div>
      );
    }
    if (!myTurnToAct) {
      const who =
        game.phase === 'mulligan' ? 'Opponent is deciding on their hand…' : mode === 'ai' ? 'AI is thinking…' : 'Waiting for opponent…';
      return <div className="waiting">{game.winner ? '' : who}</div>;
    }
    if (aiming) {
      return (
        <div className="actions">
          <span className="prompt">Choose a target…</span>
          <button onClick={() => send({ type: 'cancelMode' })}>Cancel</button>
        </div>
      );
    }
    if (cycleMode) {
      return (
        <div className="actions">
          <span className="prompt">⟳ Choose a card to cycle…</span>
          <HelpLink page="cycling" onOpen={openHelp} />
          <button onClick={() => send({ type: 'cancelMode' })}>Cancel</button>
        </div>
      );
    }
    if (equipIid) {
      return (
        <div className="actions">
          <span className="prompt">⚔ Choose a creature to equip…</span>
          <HelpLink page="equipment" onOpen={openHelp} />
          <button onClick={() => send({ type: 'cancelMode' })}>Cancel</button>
        </div>
      );
    }
    if (abilityMode) {
      return (
        <div className="actions">
          <span className="prompt">✦ Choose a creature to use its ability…</span>
          <HelpLink page="activated" onOpen={openHelp} />
          <button onClick={() => send({ type: 'cancelMode' })}>Cancel</button>
        </div>
      );
    }
    switch (game.phase) {
      case 'mulligan': {
        // The opening hand is on the table below; this is the keep-or-mulligan decision about it.
        const taken = game.mulligan?.taken[localId] ?? 0;
        return (
          <div className="actions">
            <span className="prompt">Keep this hand?</span>
            <button className="primary" onClick={() => act({ type: 'keepHand' })}>
              Keep hand
            </button>
            {taken < MAX_MULLIGANS && (
              <button onClick={() => act({ type: 'mulligan' })}>
                Mulligan ({OPENING_HAND - taken - 1})
              </button>
            )}
          </div>
        );
      }
      case 'main1': {
        // End the turn in one click: advance straight past combat + end.
        const endTurn = () => {
          act({ type: 'advance' }); // main1 -> combat_attack
          act({ type: 'advance' }); // combat_attack -> end
          act({ type: 'advance' }); // end -> next turn
        };
        // No creature can attack → combat is pointless; offer only End Turn.
        if (!canAnyAttack) {
          // Nothing castable, no flashback, nothing to attack with: say so, and make
          // End Turn pulse straight away (no 5s wait) — it is the only thing left to do.
          const noMovesLeft = !me.hand.some(canPlay) && !me.graveyard.some(canFlashback) && !me.graveyard.some(canUnearth) && !anyCyclable && !anyActivatable;
          return (
            <div className="actions">
              {noMovesLeft && <span className="prompt nomoves">No more moves</span>}
              {abilityBtn}
              {cycleBtn}
              <button className={'primary' + (noMovesLeft ? ' urgent' : '')} onClick={endTurn}>
                End Turn
              </button>
            </div>
          );
        }
        // Attackers available: offer Combat, or End Turn to skip it entirely.
        return (
          <div className="actions">
            <button className="primary" onClick={() => act({ type: 'advance' })}>
              Go to Combat
            </button>
            {abilityBtn}
              {cycleBtn}
            <button className="primary" onClick={endTurn}>End Turn</button>
          </div>
        );
      }
      case 'combat_attack':
        // No creature can attack → no buttons; the auto-skip effect advances combat.
        if (!canAnyAttack) {
          return (
            <div className="actions">
              <span className="prompt">⚔ No creatures ready to attack…</span>
            </div>
          );
        }
        return (
          <div className="actions">
            {attackTotals && <CombatTallyChip t={attackTotals} />}
            <span className="prompt">⚔ Select creatures to attack</span>
            <button className="primary" onClick={() => send({ type: 'confirmAttack' })}>
              Attack ({attackers.size})
            </button>
            <button onClick={() => act({ type: 'advance' })}>Skip Combat</button>
          </div>
        );
      case 'combat_block': {
        const instantHint = instantInHand && (
          <span className="prompt-hint">…or cast a glowing card</span>
        );
        // No creature can block. Still let them cast an instant (or pass) if they have one;
        // otherwise the auto-resolve effect lets damage through.
        if (!canAnyBlock) {
          return (
            <div className="actions">
              {blockTotals && <CombatTallyChip t={blockTotals} />}
              <div className="prompt-stack">
                <span className="prompt">🛡 No blockers available…</span>
                {instantHint}
              </div>
              {instantInHand && (
                <button onClick={() => act({ type: 'declareBlockers', blocks: {} })}>
                  Let it through
                </button>
              )}
            </div>
          );
        }
        return (
          <div className="actions">
            {blockTotals && <CombatTallyChip t={blockTotals} />}
            <div className="prompt-stack">
              <span className="prompt">
                {pendingBlocker ? 'Click an attacker to block' : 'Click your blocker, then its target'}
              </span>
              {instantHint}
            </div>
            <button className="primary" onClick={() => send({ type: 'confirmBlocks' })}>
              Confirm Blocks
            </button>
            <button onClick={() => act({ type: 'declareBlockers', blocks: {} })}>No Blocks</button>
          </div>
        );
      }
      case 'end':
        return (
          <div className="actions">
            <button className="primary" onClick={() => act({ type: 'advance' })}>
              End Turn
            </button>
          </div>
        );
    }
  }

  return (
    <HoverCtx.Provider value={setHovered}>
      <LayoutGroup>
        {/* nudge-main: your main phase with nothing pending — CSS pulses the playable
            hand cards (after a delay) so the next move is easy to spot */}
        <div
          className={
            'board' +
            (depth ? ' depth-3d' : '') +
            (cardsLocked ? ' cards-locked' : '') +
            (held ? ' holding' : '') +
            (myTurnToAct && game.phase === 'main1' && !aiming && !game.pending && !game.winner
              ? ' nudge-main'
              : '')
          }
        >
          <header className="topbar">
            <button className="menu-btn" onClick={() => setMenuOpen(true)} aria-label="Menu" title="Menu">
              ☰
            </button>
            <PhaseBar game={live} myId={liveLocal} />
            <div className="topbar-right">
              {mode === 'pvp' && <span className="role">You are {myId}</span>}
              <Rulebook label={false} />
            </div>
          </header>

          {/* Opponent */}
          <section className={'player-zone opp' + (game.active === oppId && !game.winner ? ' turn' : '')}>
            <PlayerBar
              p={opp}
              side={oppId}
              mana={{ avail: availableMana(opp), total: opp.battlefield.filter(isLand).length }}
              onFace={() => send({ type: 'faceTap', side: oppId })}
              targetable={playerTargetable(ix, ctx)}
              acting={!game.winner && actor === oppId}
              onGraveyard={() => setZone('oppGraveyard')}
            />
            <div className="hand opp-hand">
              <AnimatePresence>
                {opp.hand.map((c) => (
                  <CardView key={c.iid} inst={c} faceDown />
                ))}
              </AnimatePresence>
            </div>
            {permanents(oppId, oppId)}
          </section>

          <section className="center">{actionButtons()}</section>

          {/* Me */}
          <section className={'player-zone me' + (game.active === localId && !game.winner ? ' turn' : '')}>
            {permanents(localId, localId, true)}
            <div className="player-dock">
              {/* tabIndex -1: not a tab stop itself, but a place to put focus back
                  when the focused card is played and leaves the DOM. */}
              <div className="hand" data-focus-zone tabIndex={-1}>
                <AnimatePresence>
                  {me.hand.map((c) => (
                    <CardView
                      key={c.iid}
                      inst={c}
                      onClick={() => send({ type: 'handTap', iid: c.iid })}
                      dim={handView(ix, ctx, c).dim}
                      greenGlow={handView(ix, ctx, c).glow}
                      draggable={handView(ix, ctx, c).draggable}
                      onDragChange={setDragActive}
                      onDrop={(point) => dropPlay(c, point)}
                    />
                  ))}
                </AnimatePresence>
              </div>
              <div className="player-platform">
                <button
                  className="zone-btn left"
                  onClick={() => setZone('graveyard')}
                  title="View graveyard"
                >
                  ⚰ {me.graveyard.length}
                </button>
                <PlayerBar
                  p={me}
                  side={localId}
                  mana={{ avail: availableMana(me), total: me.battlefield.filter(isLand).length }}
                  onFace={() => send({ type: 'faceTap', side: localId })}
                  targetable={playerTargetable(ix, ctx)}
                  acting={!game.winner && actor === localId}
                  self
                />
                <button
                  // You lose by drawing from an empty deck, so the last few cards matter.
                  className={'zone-btn right' + (me.library.length <= 5 ? ' low' : '')}
                  onClick={() => setZone('deck')}
                  title={
                    me.library.length <= 5
                      ? `View deck — only ${me.library.length} left; you lose if you must draw from an empty deck`
                      : 'View deck'
                  }
                >
                  🂠 {me.library.length}
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* Everything below renders OUTSIDE `.board` on purpose. `.board` gets a CSS
        transform during screen-shake fx (chargeShake / combat face-hit impact),
        and a transformed ancestor becomes the containing block for its
        `position: fixed` descendants per spec — silently breaking every fixed fx
        overlay's viewport-relative coordinates for as long as the shake runs
        (this is what misplaced the charge-up orb). Rendering these as siblings
        of `.board`, not children, keeps them truly viewport-fixed regardless of
        what `.board` is doing. */}
        <BoardFx game={live} locked={cardsLocked} />
        <BlockLines lines={blockLines} />
        <CastSpotlight />
        {!game.winner && <div className={'turn-glow ' + (game.active === localId ? 'me' : 'foe')} aria-hidden />}
        <PhaseBanner game={live} localId={liveLocal} guided={guided} onLock={lock} />

        <AnimatePresence>
          {hovered && !aiming && !game.pending && (
            <CardPreview key={hovered.iid} inst={hovered} side={previewSide(hovered.iid)} />
          )}
        </AnimatePresence>

        <AnimatePresence>
          {zone && (
            <ZoneViewer
              key={zone}
              title={
                zone === 'deck' ? 'Your Deck' : zone === 'graveyard' ? 'Graveyard' : "Opponent's Graveyard"
              }
              cards={zone === 'deck' ? me.library : zone === 'graveyard' ? me.graveyard : opp.graveyard}
              onClose={() => setZone(null)}
              unearth={
                zone === 'graveyard'
                  ? {
                      can: canUnearth,
                      cast: (c) => {
                        setZone(null);
                        act({ type: 'unearth', iid: c.iid });
                      },
                    }
                  : undefined
              }
              flashback={
                zone === 'graveyard'
                  ? {
                      can: canFlashback,
                      cast: (c) => {
                        setZone(null);
                        dispatch({ type: 'castSorcery', iid: c.iid });
                      },
                    }
                  : undefined
              }
            />
          )}
        </AnimatePresence>

        {ix.mode.kind === 'castOptions' && me.hand.some((h) => h.iid === (ix.mode as { iid: string }).iid) && !game.pending && (
          <CastOptions
            def={getDef(me.hand.find((h) => h.iid === (ix.mode as { iid: string }).iid)!.def)}
            mana={availableMana(me)}
            onCancel={() => send({ type: 'cancelMode' })}
            onHelp={() => openHelp('cast-options')}
            onCast={(o) => send({ type: 'castChosen', opts: o })}
          />
        )}
        {game.pending?.kind === 'scry' && myTurnToAct && me.library[game.pending.seen ?? 0] && (
          <ScryPrompt
            card={me.library[game.pending.seen ?? 0]}
            index={(game.pending.seen ?? 0)}
            total={(game.pending.seen ?? 0) + (game.pending.left ?? 1)}
            onKeep={() => dispatch({ type: 'scry', bottom: false })}
            onBottom={() => dispatch({ type: 'scry', bottom: true })}
            onHelp={() => openHelp('effects')}
          />
        )}

        {/* Guided-mode coach bubble (one at a time, anchored to the relevant UI) */}
        <AnimatePresence>
          {tip && !hushed.has(tip.key) && (
            <CoachBubble
              key={tip.key}
              tip={tip}
              onHush={(k) => setHushed((h) => new Set(h).add(k))}
            />
          )}
        </AnimatePresence>

        <div className="announce-wrap">
          <AnimatePresence>
            {announce && (
              <motion.div
                key={announce.id}
                className={
                  'announce' +
                  (announce.text.includes('✦') ? ' skill' : '')
                }
                initial={{ opacity: 0, scale: 0.8, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 1.1 }}
                transition={{ type: 'spring', stiffness: 400, damping: 26 }}
              >
                {announce.text}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div ref={dragBounds} className="drag-layer" />
        {showLog && <ActionLog log={game.log} myId={myId} boundsRef={dragBounds} />}
        {mode === 'pvp' && <ChatDock />}

        {error && (
          <div className="toast" onClick={clearError}>
            {error}
          </div>
        )}

        {/* The peer went quiet but the match is still recoverable: the transport
            resyncs by itself if they come back, and only gives up after a long
            grace period. Informational only — play is already blocked because it
            is not this client's turn to act. */}
        {mode === 'pvp' && peerStale && !game.winner && (
          <div className="toast net-stale" role="status">
            <span className="net-stale-dot" aria-hidden /> Opponent connection lost — reconnecting…
          </div>
        )}

        {/* Burger menu modal */}
        <AnimatePresence>
          {menuOpen && (
            <motion.div
              className="overlay"
              onClick={() => setMenuOpen(false)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              <motion.div
                className="game-menu"
                onClick={(e) => e.stopPropagation()}
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 320, damping: 26 }}
              >
                <button className="modal-x" onClick={() => setMenuOpen(false)} aria-label="Close">
                  ×
                </button>
                <h2 className="game-menu-title">Menu</h2>
                <button
                  className="game-menu-item danger"
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirmAbort(true);
                  }}
                >
                  Abort Match
                </button>
                <button
                  className="game-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    setRulesOpen(true);
                  }}
                >
                  Field Manual
                </button>
                <button
                  className={'game-menu-item toggle' + (guided ? ' on' : '')}
                  onClick={() => {
                    setGuided(!guided);
                    if (!guided) setHushed(new Set()); // re-enabling revives dismissed tips
                  }}
                >
                  Guided Mode
                  <span className="toggle-pill" aria-hidden>
                    {guided ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  className={'game-menu-item toggle' + (depth ? ' on' : '')}
                  onClick={() => setDepth(!depth)}
                >
                  3D Table
                  <span className="toggle-pill" aria-hidden>
                    {depth ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  className={'game-menu-item toggle' + (showLog ? ' on' : '')}
                  onClick={() => setShowLog(!showLog)}
                  title="Show or hide the Activity panel, the running log of what has happened"
                >
                  Activity
                  <span className="toggle-pill" aria-hidden>
                    {showLog ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  className={'game-menu-item toggle' + (shareStats ? ' on' : '')}
                  onClick={() => setShareStats(!shareStats)}
                  title="Send anonymous results of finished matches (decks, winner, turns, cards played) to help balance the game. Nothing about you is sent."
                >
                  Share Stats
                  <span className="toggle-pill" aria-hidden>
                    {shareStats ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  className={'game-menu-item toggle' + (!muted ? ' on' : '')}
                  onClick={() => setMuted(!muted)}
                >
                  Sound
                  <span className="toggle-pill" aria-hidden>
                    {muted ? 'OFF' : 'ON'}
                  </span>
                </button>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Abort confirmation */}
        <AnimatePresence>
          {confirmAbort && (
            <motion.div
              className="overlay"
              onClick={() => setConfirmAbort(false)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              <motion.div
                className="game-menu confirm"
                onClick={(e) => e.stopPropagation()}
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 320, damping: 26 }}
              >
                <button className="modal-x" onClick={() => setConfirmAbort(false)} aria-label="Close">
                  ×
                </button>
                <h2 className="game-menu-title">Abort match?</h2>
                <p className="game-menu-msg">You’ll forfeit this match and return to the main menu.</p>
                <div className="game-menu-row">
                  <button
                    className="game-menu-item danger"
                    onClick={() => {
                      setConfirmAbort(false);
                      abortMatch();
                    }}
                  >
                    Yes, abort
                  </button>
                  <button className="game-menu-item" onClick={() => setConfirmAbort(false)}>
                    Cancel
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* the Field Manual, opened from the game menu */}
        <Rulebook
          trigger={false}
          open={rulesOpen}
          page={helpPage}
          onOpenChange={(v) => {
            setRulesOpen(v);
            if (!v) setHelpPage(undefined);
          }}
        />

        {/* Game over (a winner) or PvP forfeit (opponent left) -> animated stats. */}
        {(game.winner || forfeit) && (
          <ResultScreen
            game={game}
            myId={myId}
            reason={forfeit && !game.winner ? forfeit.reason : undefined}
            onMenu={toMenu}
            onPlayAgain={mode === 'ai' ? playAgain : undefined}
          />
        )}
      </LayoutGroup>
    </HoverCtx.Provider>
  );
}
