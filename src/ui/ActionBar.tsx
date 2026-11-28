import type { Action, GameState, PlayerId } from '../engine/types';
import type { Mode } from '../store/gameStore';
import { MAX_MULLIGANS, OPENING_HAND } from '../engine/state';
import type { HelpPageId } from '../rulebook/content';
import { CombatTallyChip } from './CombatTallyChip';
import type { CombatTally } from './combatTally';
import { enterVerbFor, triggerNameOf } from './coachTip';
import { HelpLink } from './HelpLink';
import type { Event } from './interaction';

export interface ActionBarProps {
  game: GameState;
  mode: Mode;
  myTurnToAct: boolean;
  localId: PlayerId;
  /** What the player is in the middle of (from the interaction machine). */
  aiming: boolean;
  cycleMode: boolean;
  abilityMode: boolean;
  equipIid: string | null;
  ninjaIid: string | null;
  attackerCount: number;
  pendingBlocker: string | null;
  attackTotals: CombatTally | null;
  blockTotals: CombatTally | null;
  canAnyAttack: boolean;
  canAnyBlock: boolean;
  /** The defender holds a castable instant: the "...or cast a glowing card" hint. */
  instantInHand: boolean;
  /** Nothing castable, no flashback or unearth, no cycle or ability, and nothing to attack with: End Turn is all that is left. */
  noMovesLeft: boolean;
  anyActivatable: boolean;
  anyCyclable: boolean;
  send: (ev: Event) => void;
  /** An action button press: ignored while the board is held (see Board). */
  act: (a: Action) => void;
  openHelp: (page: HelpPageId) => void;
}

/** The buttons and prompts in the middle of the board: what you can do now, or what the game is waiting for. */
export function ActionBar(props: ActionBarProps) {
  const { game, mode, myTurnToAct, localId, aiming, cycleMode, abilityMode, equipIid, ninjaIid, pendingBlocker, attackTotals, blockTotals, canAnyAttack, canAnyBlock, instantInHand, noMovesLeft, anyActivatable, anyCyclable, send, act, openHelp } = props;
  const triggerName = triggerNameOf(game);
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
            Attack ({props.attackerCount})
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
  return null;
}
