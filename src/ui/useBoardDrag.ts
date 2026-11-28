import { useRef, useState } from 'react';
import { getDef } from '../cards/cards';
import type { Action, CardInstance, PlayerId } from '../engine/types';
import { useGame } from '../store/gameStore';
import { attackDraggable as canDragAttack, type Ctx, type Event, type Interaction } from './interaction';

/**
 * Dragging on the board. A hand card dropped on your own battlefield is played; one of your ready creatures dropped on the enemy's zone
 * goes to combat with that creature already picked as the attacker (only in your Main phase; the machine says which creatures qualify).
 */
export function useBoardDrag(opts: {
  ix: Interaction;
  ctx: Ctx;
  localId: PlayerId;
  cardsLocked: boolean;
  dispatch: (a: Action) => void;
  send: (ev: Event) => void;
}) {
  const { ix, ctx, localId, cardsLocked, dispatch, send } = opts;
  const [dragActive, setDragActive] = useState(false); // a hand card is being dragged
  const [atkDrag, setAtkDrag] = useState<string | null>(null); // the creature being dragged toward the enemy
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

  return { dragActive, setDragActive, atkDrag, setAtkDrag, myFieldRef, dropPlay, attackDraggable, dropAttack };
}
