import { AnimatePresence, motion } from 'framer-motion';
import { useGame } from '../store/gameStore';

interface Props {
  menuOpen: boolean;
  confirmAbort: boolean;
  onCloseMenu: () => void;
  /** "Abort Match" was chosen in the menu: close it and ask for confirmation. */
  onAskAbort: () => void;
  onCloseAbort: () => void;
  /** The abort was confirmed. */
  onAbort: () => void;
  onOpenManual: () => void;
  /** Guided mode was switched back ON: dismissed coach tips come back. */
  onGuidedOn: () => void;
}

/** The burger menu (switches, Field Manual, Abort) and its abort confirmation. Rendered outside `.board` (see Board). */
export function GameMenus({ menuOpen, confirmAbort, onCloseMenu, onAskAbort, onCloseAbort, onAbort, onOpenManual, onGuidedOn }: Props) {
  const guided = useGame((s) => s.guided);
  const setGuided = useGame((s) => s.setGuided);
  const depth = useGame((s) => s.depth);
  const setDepth = useGame((s) => s.setDepth);
  const showLog = useGame((s) => s.showLog);
  const setShowLog = useGame((s) => s.setShowLog);
  const shareStats = useGame((s) => s.shareStats);
  const setShareStats = useGame((s) => s.setShareStats);
  const muted = useGame((s) => s.muted);
  const setMuted = useGame((s) => s.setMuted);
  return (
    <>
      {/* Burger menu modal */}
      <AnimatePresence>
        {menuOpen && (
          <motion.div
            className="overlay"
            onClick={onCloseMenu}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              className="game-menu"
              onClick={(e) => e.stopPropagation()}
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 26 }}
            >
              <button className="modal-x" onClick={onCloseMenu} aria-label="Close">
                ×
              </button>
              <h2 className="game-menu-title">Menu</h2>
              <button className="game-menu-item danger" onClick={onAskAbort}>
                Abort Match
              </button>
              <button className="game-menu-item" onClick={onOpenManual}>
                Field Manual
              </button>
              <button
                className={'game-menu-item toggle' + (guided ? ' on' : '')}
                onClick={() => {
                  setGuided(!guided);
                  if (!guided) onGuidedOn(); // re-enabling revives dismissed tips
                }}
              >
                Guided Mode
                <span className="toggle-pill" aria-hidden>
                  {guided ? 'ON' : 'OFF'}
                </span>
              </button>
              <button className={'game-menu-item toggle' + (depth ? ' on' : '')} onClick={() => setDepth(!depth)}>
                3D Table
                <span className="toggle-pill" aria-hidden>
                  {depth ? 'ON' : 'OFF'}
                </span>
              </button>
              <button
                className={'game-menu-item toggle' + (showLog ? ' on' : '')}
                onClick={() => setShowLog(!showLog)}
                title="Show or hide the Activity panel, the running log of what has happened"
              >
                Activity
                <span className="toggle-pill" aria-hidden>
                  {showLog ? 'ON' : 'OFF'}
                </span>
              </button>
              <button
                className={'game-menu-item toggle' + (shareStats ? ' on' : '')}
                onClick={() => setShareStats(!shareStats)}
                title="Send anonymous results of finished matches (decks, winner, turns, cards played) to help balance the game. Nothing about you is sent."
              >
                Share Stats
                <span className="toggle-pill" aria-hidden>
                  {shareStats ? 'ON' : 'OFF'}
                </span>
              </button>
              <button className={'game-menu-item toggle' + (!muted ? ' on' : '')} onClick={() => setMuted(!muted)}>
                Sound
                <span className="toggle-pill" aria-hidden>
                  {muted ? 'OFF' : 'ON'}
                </span>
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Abort confirmation */}
      <AnimatePresence>
        {confirmAbort && (
          <motion.div
            className="overlay"
            onClick={onCloseAbort}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              className="game-menu confirm"
              onClick={(e) => e.stopPropagation()}
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 26 }}
            >
              <button className="modal-x" onClick={onCloseAbort} aria-label="Close">
                ×
              </button>
              <h2 className="game-menu-title">Abort match?</h2>
              <p className="game-menu-msg">You’ll forfeit this match and return to the main menu.</p>
              <div className="game-menu-row">
                <button className="game-menu-item danger" onClick={onAbort}>
                  Yes, abort
                </button>
                <button className="game-menu-item" onClick={onCloseAbort}>
                  Cancel
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
