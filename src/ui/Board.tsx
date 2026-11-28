import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import { useGame } from '../store/gameStore';
import { getDef } from '../cards/cards';
import { actorOf, availableMana, canAttack, canBlock, hasKeyword, isCreature, isLand } from '../engine/rules';
import type { Action, CardInstance, PlayerId } from '../engine/types';
import { opponentOf } from '../engine/types';
import { CardView } from './CardView';
import { playOptions } from './playOptions';
import { liveAttackers } from './blockSelection';
import { attackDraggable as canDragAttack, creatureTargetable, playerTargetable, type Ctx, type Effect } from './interaction';
import { useInteraction } from './useInteraction';
import { useBoardHold } from './useBoardHold';
import { useAnnouncements } from './useAnnouncements';
import { useHasteTags } from './useHasteTags';
import { BoardPrompts, type Zone } from './BoardPrompts';
import { PlayerDock } from './PlayerDock';
import { BlockLines, type BlockLine } from './BlockLines';
import { CardPreview } from './CardPreview';
import { HoverCtx } from './hover';
import { PhaseBar } from './PhaseBar';
import { Rulebook } from './Rulebook';
import type { HelpPageId } from '../rulebook/content';
import { BoardFx } from './BoardFx';
import { CastSpotlight } from './CastSpotlight';
import { warmIaijutsuClip } from './cinematics';
import { PhaseBanner } from './PhaseBanner';
import { ActionBar } from './ActionBar';
import { Battlefield } from './Battlefield';
import { GameMenus } from './GameMenus';
import { coachTip } from './coachTip';
import { attackTally, blockTally } from './combatTally';
import { PlayerBar } from './PlayerBar';
import { ResultScreen } from './ResultScreen';
import { CoachBubble } from './GuideCoach';
import { ActionLog } from './ActionLog';
import { ChatDock } from './ChatDock';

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
  const showLog = useGame((s) => s.showLog);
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
  const hasteIids = useHasteTags(game); // haste creatures that entered this turn wear a "Can Attack" tag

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
  const [zone, setZone] = useState<Zone | null>(null);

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

  // The centre banner (log lines, "blocked!", autopilot notices) and the combat impact delays: see useAnnouncements.
  const { announce, say, impactDelays } = useAnnouncements(game, live, mode, myId, guided, dispatch);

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
    else if (e.kind === 'announce') say(e.text, e.ms);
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

  // Guided mode: the ONE tip that matches the current situation (a pure function, coachTip.ts).
  const tip = coachTip({ game, guided, forfeit: !!forfeit, myTurnToAct, me, aiming, playable: opts.playable, canAnyAttack, canAnyBlock, attackerCount: attackers.size, pendingBlocker });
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

  // ---- render helpers ----

  const pendingBlockerCard = pendingBlocker
    ? (game.players[localId].battlefield.find((x) => x.iid === pendingBlocker) ?? null)
    : null;

  const blockedNow = new Set(Object.values(blocks));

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

  // The damage readout (attack: what the chosen attackers could deal; block: what is coming and what is left).
  const noMovesLeft = !me.hand.some(canPlay) && !me.graveyard.some(canFlashback) && !me.graveyard.some(canUnearth) && !anyCyclable && !anyActivatable;
  const attackTotals = game.phase === 'combat_attack' && myTurnToAct ? attackTally(game, attackers) : null;
  const blockTotals = game.phase === 'combat_block' && myTurnToAct && !game.pending ? blockTally(game, blocks) : null;

  const fieldProps = {
    game,
    localId,
    myTurnToAct,
    inBlock,
    liveAtk,
    attackers,
    attackingIids,
    blocks,
    pendingBlocker,
    pendingBlockerCard,
    impactDelays,
    atkDrag,
    dragActive,
    denied,
    hasteIids,
    equipIid,
    canEquip,
    targetable: (c: CardInstance, side: PlayerId) => creatureTargetable(ix, ctx, c, side),
    attackDraggable,
    onAttackDragChange: setAtkDrag,
    onDropAttack: dropAttack,
    send,
  };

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
            <Battlefield
              {...fieldProps}
              pid={oppId}
              side={oppId}
            />
          </section>

          <section className="center">
            <ActionBar
              game={game}
              mode={mode}
              myTurnToAct={myTurnToAct}
              localId={localId}
              aiming={aiming}
              cycleMode={cycleMode}
              abilityMode={abilityMode}
              equipIid={equipIid}
              ninjaIid={ninjaIid}
              attackerCount={attackers.size}
              pendingBlocker={pendingBlocker}
              attackTotals={attackTotals}
              blockTotals={blockTotals}
              canAnyAttack={canAnyAttack}
              canAnyBlock={canAnyBlock}
              instantInHand={instantInHand}
              noMovesLeft={noMovesLeft}
              anyActivatable={anyActivatable}
              anyCyclable={anyCyclable}
              send={send}
              act={act}
              openHelp={openHelp}
            />
          </section>

          {/* Me */}
          <section className={'player-zone me' + (game.active === localId && !game.winner ? ' turn' : '')}>
            <Battlefield
              {...fieldProps}
              pid={localId}
              side={localId}
              mine
              fieldRef={myFieldRef}
            />
            <PlayerDock
              game={game}
              localId={localId}
              actor={actor}
              ix={ix}
              ctx={ctx}
              send={send}
              onDragChange={setDragActive}
              onDropPlay={dropPlay}
              onOpenZone={setZone}
            />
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

        <BoardPrompts
          game={game}
          localId={localId}
          myTurnToAct={myTurnToAct}
          mode={ix.mode}
          zone={zone}
          onCloseZone={() => setZone(null)}
          canUnearth={canUnearth}
          canFlashback={canFlashback}
          act={act}
          dispatch={dispatch}
          send={send}
          openHelp={openHelp}
        />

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

        <GameMenus
          menuOpen={menuOpen}
          confirmAbort={confirmAbort}
          onCloseMenu={() => setMenuOpen(false)}
          onAskAbort={() => {
            setMenuOpen(false);
            setConfirmAbort(true);
          }}
          onCloseAbort={() => setConfirmAbort(false)}
          onAbort={() => {
            setConfirmAbort(false);
            abortMatch();
          }}
          onOpenManual={() => {
            setMenuOpen(false);
            setRulesOpen(true);
          }}
          onGuidedOn={() => setHushed(new Set())}
        />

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
