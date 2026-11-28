import { AnimatePresence } from 'framer-motion';
import { availableMana, isLand } from '../engine/rules';
import type { CardInstance, GameState, PlayerId } from '../engine/types';
import { CardView } from './CardView';
import type { Ctx, Interaction } from './interaction';
import { handView, playerTargetable } from './interaction';
import type { Event } from './interaction';
import { PlayerBar } from './PlayerBar';

interface Props {
  game: GameState;
  localId: PlayerId;
  /** Who acts now (the acting ring). */
  actor: PlayerId;
  ix: Interaction;
  ctx: Ctx;
  send: (ev: Event) => void;
  onDragChange: (on: boolean) => void;
  onDropPlay: (c: CardInstance, point: { x: number; y: number }) => void;
  onOpenZone: (zone: 'deck' | 'graveyard') => void;
}

/** The local player's hand, graveyard / deck buttons and player bar (the bottom edge of the board). */
export function PlayerDock({ game, localId, actor, ix, ctx, send, onDragChange, onDropPlay, onOpenZone }: Props) {
  const me = game.players[localId];
  return (
    <div className="player-dock">
      {/* tabIndex -1: not a tab stop itself, but a place to put focus back
          when the focused card is played and leaves the DOM. */}
      <div className="hand" data-focus-zone tabIndex={-1}>
        <AnimatePresence>
          {me.hand.map((c) => {
            const view = handView(ix, ctx, c);
            return (
              <CardView
                key={c.iid}
                inst={c}
                onClick={() => send({ type: 'handTap', iid: c.iid })}
                dim={view.dim}
                greenGlow={view.glow}
                draggable={view.draggable}
                onDragChange={onDragChange}
                onDrop={(point) => onDropPlay(c, point)}
              />
            );
          })}
        </AnimatePresence>
      </div>
      <div className="player-platform">
        <button className="zone-btn left" onClick={() => onOpenZone('graveyard')} title="View graveyard">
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
          onClick={() => onOpenZone('deck')}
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
  );
}
