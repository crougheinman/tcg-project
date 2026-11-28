import { useEffect, useRef, useState } from 'react';

/**
 * A click on a summoning-sick (or tapped) creature: it shakes its head and sheds a tear. `denied.n` re-keys the tear so a second click
 * replays it; it clears itself after 1.5 s.
 */
export function useDenyTired() {
  const [denied, setDenied] = useState<{ iid: string; n: number } | null>(null);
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
  return { denied, denyTired };
}
