import { useCallback, useEffect, useRef, useState } from 'react';
import { IDLE, step, type Ctx, type Effect, type Event, type Interaction } from './interaction';

/**
 * Runs the interaction state machine (interaction.ts) for the board: holds its state, feeds it events with the facts about the game
 * as of the last render, and hands the effects it returns to `perform` (send an action, show a notice, shake a card).
 *
 * The state lives in a ref as well as in React state so that two events in one tick (a tap, then a sync in the same commit) each
 * see the result of the one before; React state is only what triggers the redraw.
 */
export function useInteraction(ctx: Ctx, perform: (e: Effect) => void): readonly [Interaction, (ev: Event) => void] {
  const [ix, setIx] = useState<Interaction>(IDLE);
  const ixRef = useRef(ix);
  const ctxRef = useRef(ctx);
  const performRef = useRef(perform);
  useEffect(() => {
    ctxRef.current = ctx;
    performRef.current = perform;
  });
  const send = useCallback((ev: Event) => {
    const r = step(ixRef.current, ev, ctxRef.current);
    if (r.state !== ixRef.current) {
      ixRef.current = r.state;
      setIx(r.state);
    }
    for (const e of r.effects) performRef.current(e);
  }, []);
  return [ix, send] as const;
}
