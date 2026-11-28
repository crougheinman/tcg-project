import { lazy, Suspense, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'framer-motion';
import { MANUAL_NAME } from './manualName';

// The Field Manual (what used to be the plain "Rulebook"). Reusable: it renders its own book button and, when opened, the
// book overlay. Only this small shell is in the main bundle; the book itself (`RulebookBook.tsx`, with all the manual's text
// and figures) is fetched the first time someone opens it.

const Book = lazy(() => import('./RulebookBook'));

export function Rulebook({
  label = true,
  icon = true,
  trigger = true,
  open: openProp,
  onOpenChange,
  page: startPage,
}: {
  label?: boolean;
  icon?: boolean; // render the 📖 glyph
  trigger?: boolean; // render the 📖 button (false = controlled externally)
  open?: boolean; // controlled open state
  onOpenChange?: (v: boolean) => void;
  page?: string; // page id to open at (default: the first page)
}) {
  const [openState, setOpenState] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : openState;
  const setOpen = (v: boolean) => (controlled ? onOpenChange?.(v) : setOpenState(v));
  return (
    <>
      {trigger && (
        <button className="book-btn" onClick={() => setOpen(true)} title={MANUAL_NAME} aria-label={`Open ${MANUAL_NAME.toLowerCase()}`}>
          {icon && (
            <span className="book-ico" aria-hidden>
              📖
            </span>
          )}
          {label && <span>{MANUAL_NAME}</span>}
        </button>
      )}
      {/* In a portal on <body>: opened from the game's top bar, the book would sit inside the board's stacking context, and the phase
          banners and the Activity panel would paint over it. */}
      {createPortal(
        <AnimatePresence>
          {open && (
            <Suspense key="book" fallback={null}>
              <Book onClose={() => setOpen(false)} startPage={startPage} />
            </Suspense>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
