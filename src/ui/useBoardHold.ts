import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameState } from '../engine/types';
import { combatJustResolved } from './firstStrike';
import { useLockFailsafe } from './useLockFailsafe';

/**
 * The board hold: a phase change plays its banner first, so the board keeps showing the state from BEFORE the change (nothing draws,
 * untaps or slides) and the cards are locked until the banner has left, then it catches up with `live`. A combat clash is never
 * held: its fx need the real state at once.
 *
 *   game         what to draw: the held state while a banner plays, else the live one
 *   held         the board is drawn from a held state (the action buttons then do nothing: they would dispatch against the live one)
 *   cardsLocked  taps are ignored (a banner is on its way in, up, and out), even when nothing is held (after a combat resolves)
 *   lock(v)      PhaseBanner's `onLock`: false releases the hold and the lock
 *
 * Moved out of Board.tsx unchanged (Phase 3 of docs/REFACTOR_PLAN.md); see "Phase banners" in CLAUDE.md for the timings and the failsafe.
 */
export function useBoardHold(live: GameState): { game: GameState; held: boolean; cardsLocked: boolean; lock: (v: boolean) => void } {
  const [hold, setHold] = useState<GameState | null>(null);
  const holdKey = live.phase === 'mulligan' ? null : `${live.turn}:${live.active}:${live.phase}`;
  const [seenHoldKey, setSeenHoldKey] = useState(holdKey);
  const shownGame = useRef(live); // what the last render drew
  const prevLive = useRef(live); // the live state before this one
  if (holdKey !== seenHoldKey) {
    setSeenHoldKey(holdKey);
    if (holdKey !== null && !hold && !live.winner && !combatJustResolved(prevLive.current, live)) setHold(shownGame.current);
  }
  const game = hold && !live.winner ? hold : live;

  // Cards can't be clicked while a phase banner is on its way in, up, and out (PhaseBanner).
  const [cardsLocked, setCardsLocked] = useState(false);
  const lock = useCallback((v: boolean) => {
    setCardsLocked(v);
    if (!v) setHold(null);
  }, []);
  // failsafe: a banner that never reports back (covers a held board AND locked cards: after a combat resolves nothing is held)
  const releaseLock = useCallback(() => lock(false), [lock]);
  useLockFailsafe(hold !== null || cardsLocked, releaseLock);

  useEffect(() => {
    shownGame.current = game;
    prevLive.current = live;
  });
  return { game, held: hold !== null, cardsLocked, lock };
}
