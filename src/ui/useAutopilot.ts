import { useEffect, useRef } from 'react';
import { useGame } from '../store/gameStore';
import type { Action, GameState, PlayerId } from '../engine/types';
import { autopilot } from './autopilot';

/**
 * Plays the moves `autopilot` (autopilot.ts) says are not worth a decision: shows the notice, waits (longer in guided mode, so a learner
 * can see why combat skipped), then sends the action if the game is still in the same phase. Once per combat (the move's key).
 */
export function useAutopilot(
  game: GameState,
  mode: string,
  me: PlayerId,
  guided: boolean,
  dispatch: (a: Action) => void,
  announce: (text: string, ms: number) => void,
): void {
  const done = useRef<Record<string, string>>({});
  useEffect(() => {
    const m = autopilot(game, mode, me);
    if (!m || done.current[m.kind] === m.key) return;
    done.current[m.kind] = m.key;
    announce(m.text, m.ms);
    const t = setTimeout(
      () => {
        if (useGame.getState().game?.phase === m.phase) dispatch(m.action);
      },
      guided ? 2800 : 1500,
    );
    return () => clearTimeout(t);
    // `announce` is a fresh closure every render; the effect is keyed on the game and the settings, as the two effects it replaces were.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game, me, mode, dispatch, guided]);
}
