import { AnimatePresence, motion } from 'framer-motion';
import { getDef } from '../cards/cards';
import { canAttack, canBlock, hasKeyword, isCreature, isEquipment, isLand } from '../engine/rules';
import type { CardInstance, GameState, PlayerId } from '../engine/types';
import { CardView } from './CardView';
import { DEATH_CRACK_MS, DEATH_DUST_MS } from './fxTiming';
import type { Event } from './interaction';

export interface BattlefieldProps {
  game: GameState;
  /** Whose permanents these are, and which side of the table they are drawn on (the same player). */
  pid: PlayerId;
  side: PlayerId;
  /** The local player's own field: the drop target for a card dragged from the hand. */
  mine?: boolean;
  fieldRef?: React.Ref<HTMLDivElement>;
  localId: PlayerId;
  myTurnToAct: boolean;
  /** The block step with this player defending, and the attackers to block. */
  inBlock: boolean;
  liveAtk: CardInstance[];
  attackers: ReadonlySet<string>;
  attackingIids: ReadonlySet<string>;
  blocks: Record<string, string>;
  pendingBlocker: string | null;
  pendingBlockerCard: CardInstance | null;
  /** iid -> ms until its strike lands, for a creature killed in combat (it stays on the board until then). */
  impactDelays: Record<string, number>;
  atkDrag: string | null;
  dragActive: boolean;
  denied: { iid: string; n: number } | null;
  hasteIids: ReadonlySet<string>;
  equipIid: string | null;
  canEquip: (c: CardInstance) => boolean;
  targetable: (c: CardInstance, side: PlayerId) => boolean;
  attackDraggable: (c: CardInstance, side: PlayerId) => boolean;
  onAttackDragChange: (iid: string | null) => void;
  onDropAttack: (c: CardInstance, point: { x: number; y: number }) => void;
  send: (ev: Event) => void;
}

/** One player's permanents: creatures (with their equipment, combat tags and cues), then lands. */
export function Battlefield(props: BattlefieldProps) {
  const { game, pid, side, mine = false, fieldRef, localId, myTurnToAct, inBlock, liveAtk, attackers, attackingIids, blocks, pendingBlocker, pendingBlockerCard, impactDelays, atkDrag, dragActive, denied, hasteIids, equipIid, canEquip, targetable, attackDraggable, onAttackDragChange, onDropAttack, send } = props;
  const me = game.players[localId];
  const blockedNow = new Set(Object.values(blocks));
  // the equipment attached to creature `c` on `pid`'s side (for the tag on the creature)
  function equipmentOn(pid: PlayerId, c: CardInstance): CardInstance[] {
    return game.players[pid].battlefield.filter((e) => isEquipment(e) && e.attachedTo === c.iid);
  }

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

  const p = game.players[pid];
  const lands = p.battlefield.filter(isLand);
  const creatures = p.battlefield.filter(isCreature);
  const gear = p.battlefield.filter(isEquipment);
  const blockerOf = (atkIid: string) =>
    Object.entries(blocks).find(([, a]) => a === atkIid)?.[0];
  return (
    <div
      className={'battlefield' + (mine && dragActive ? ' drop-active' : '') + (!mine && atkDrag ? ' attack-drop' : '')}
      ref={mine ? fieldRef : undefined}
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
                targetable={targetable(c, side)}
                // With a blocker waiting for its target, dim the attackers it cannot legally
                // block (e.g. a flyer vs a ground creature) so that is clear BEFORE the tap.
                dim={!!pendingBlockerCard && attackingIids.has(c.iid) && !canBlock(pendingBlockerCard, c)}
                onClick={() => send({ type: 'creatureTap', iid: c.iid, side })}
                draggable={attackDraggable(c, side)}
                onDragChange={(on) => onAttackDragChange(on ? c.iid : null)}
                onDrop={(point) => onDropAttack(c, point)}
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
