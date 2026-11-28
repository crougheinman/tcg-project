import { useEffect, useRef, useState } from 'react';
import { hasKeyword, isCreature } from '../engine/rules';
import type { GameState, PlayerId } from '../engine/types';

/**
 * Haste creatures that entered THIS turn wear a "Can Attack" tag until the end phase.
 * Returns the iids to tag. The opening board is never tagged (the first look only records what is there).
 */
export function useHasteTags(game: GameState): ReadonlySet<string> {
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
  return hasteIids;
}
