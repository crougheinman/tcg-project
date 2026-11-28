import { useEffect, useMemo, useRef, useState } from 'react';
import type { Action, GameState, PlayerId } from '../engine/types';
import type { Mode } from '../store/gameStore';
import { humanize } from './boardLog';
import { combatImpactDelays } from './firstStrike';
import { useAutopilot } from './useAutopilot';

export interface Announce {
  id: number;
  text: string;
  ms?: number;
}

/**
 * The transient centre banner: each new log line, "your attack was blocked", and what the autopilot says when it plays a move for the
 * player. Also owns the combat impact delays (a creature killed in combat stays until its strike lands), which read the previous state.
 *
 * The effects run in a fixed order on purpose and the last notice wins: the log line, then the autopilot, then the block banner.
 */
export function useAnnouncements(
  game: GameState,
  live: GameState,
  mode: Mode,
  myId: PlayerId,
  guided: boolean,
  dispatch: (a: Action) => void,
) {
  const [announce, setAnnounce] = useState<Announce | null>(null);
  const prevLogLen = useRef(game.log.length);
  const announceId = useRef(0);
  const say = (text: string, ms?: number) => setAnnounce({ id: announceId.current++, text, ms });

  // Announce each new log entry.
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
  // when nothing can block): autopilot.ts says what, this plays it.
  useAutopilot(game, mode, myId, guided, dispatch, say);

  // Announce when an attack gets blocked — easy to miss otherwise, especially for the attacker (the engine resolves the block silently).
  const prevForBlock = useRef(live);
  // A creature killed in combat stays on the board until its strike lands (then fades under the death fx): the exit waits for its
  // entry here. Read during render, while the ref still holds the previous state, so it is ready by the render that removes the card.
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

  return { announce, say, impactDelays };
}
